import JSZip from "jszip";
import type { BusinessManifest } from "../../contracts/src/business-workflow.ts";
import { type BusinessData, sourceLabel } from "./business-data.ts";
import { businessColumn } from "./business-tables.ts";

const sheetNS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const relationshipNS =
  "http://schemas.openxmlformats.org/package/2006/relationships";
const officeNS =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const workbookType =
  "application/vnd.openxmlformats-officedocument.spreadsheetml";
const first = 8;

const xmlText = (value: string) =>
  value.replace(
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f&<>"']/gu,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[char] ?? "",
  );
const nameRef = (name: string) => "'" + name.replaceAll("'", "''") + "'!";
const range = (column: string, length: number) =>
  `$${column}$${first}:$${column}$${first + length - 1}`;

const styles = {
  default: 0,
  title: 1,
  key: 2,
  head: 3,
  money: 4,
  quantity: 5,
  rate: 6,
  costInput: 7,
  source: 8,
  check: 9,
  unitCost: 10,
  sourceText: 11,
} as const;
type Style = keyof typeof styles;
type Value = string | number | undefined;
type Cell = { value?: Value; formula?: string; style?: Style; link?: string };
type Sheet = {
  name: string;
  title: string;
  widths: number[];
  rows: Map<number, Cell[]>;
  frozen?: number;
  frozenColumns?: number;
  hidden?: number[];
};

const cell = (value: Value, style?: Style): Cell => ({ value, style });
const calc = (formula: string, value: Value, style: Style = "money"): Cell => ({
  value,
  formula,
  style,
});
const note = (value: string): Cell => cell(value, "key");
const linked = (value: string, link: string): Cell => ({
  value,
  link,
  style: "source",
});
const row = (sheet: Sheet, index: number, ...cells: Cell[]) => {
  sheet.rows.set(index, cells);
};
const columns = (sheet: Sheet, index: number, labels: string[]) =>
  row(sheet, index, ...labels.map((label) => cell(label, "head")));
const money = (cents: number | bigint) => Number(cents) / 100;
const units = (value: bigint) => Number(value) / 1_000_000;

function workbookStyles() {
  const font = (size: number, color: string, extras = "") =>
    `<font>${extras}<sz val="${size}"/><color rgb="FF${color}"/><name val="Helvetica Neue"/><family val="2"/></font>`;
  const fonts = [
    font(10, "202B32"),
    font(14, "233B50", "<b/>"),
    font(10, "233B50", "<b/>"),
    font(10, "234B75"),
    font(10, "28644D", "<u/>"),
    font(10, "475965"),
  ];
  const fills = [
    '<patternFill patternType="none"/>',
    '<patternFill patternType="gray125"/>',
    '<patternFill patternType="solid"><fgColor rgb="FFF2F2F2"/><bgColor indexed="64"/></patternFill>',
    '<patternFill patternType="solid"><fgColor rgb="FFFFF3D5"/><bgColor indexed="64"/></patternFill>',
  ];
  const xf = (
    id: number,
    font: number,
    fill = 0,
    border = 0,
    align?: string,
    indent?: number,
  ) =>
    `<xf numFmtId="${id}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="center"${align ? ` horizontal="${align}"` : ""}${indent ? ` indent="${indent}"` : ""}/></xf>`;
  const numberFormats = [
    "#,##0.00;(#,##0.00);0.00",
    "#,##0.00####;(#,##0.00####);0.00",
    "0.0%;(0.0%);0.0%",
  ];
  return `<styleSheet xmlns="${sheetNS}">
    <numFmts count="3">${numberFormats.map((code, i) => `<numFmt numFmtId="${164 + i}" formatCode="${xmlText(code)}"/>`).join("")}</numFmts>
    <fonts count="${fonts.length}">${fonts.join("")}</fonts><fills count="${fills.length}">${fills.map((fill) => `<fill>${fill}</fill>`).join("")}</fills>
    <borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FFD0D9E0"/></bottom><diagonal/></border></borders>
    <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
    <cellXfs count="12">${[xf(0, 0), xf(0, 1, 0, 1), xf(0, 5), xf(0, 2, 2, 0, "center"), xf(164, 0, 0, 0, "right"), xf(0, 0, 0, 0, "right"), xf(166, 0, 0, 0, "right"), xf(165, 3, 3, 0, "right"), xf(0, 4), xf(164, 2, 0, 1, "right"), xf(165, 0, 0, 0, "right"), xf(0, 5, 0, 0, "left", 1)].join("")}</cellXfs>
    <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
    <dxfs count="1"><dxf><font><b/><color rgb="FF9D2937"/></font><fill><patternFill patternType="solid"><fgColor rgb="FFFCE9EA"/></patternFill></fill></dxf></dxfs>
  </styleSheet>`;
}

function sheetXML(sheet: Sheet, conditional = "") {
  const limits = sheet.widths.length;
  row(
    sheet,
    2,
    ...Array.from({ length: limits }, (_, i) =>
      cell(i === 0 ? sheet.title : undefined, "title"),
    ),
  );
  row(sheet, 3, note(sheet.name));
  const links: { ref: string; location: string }[] = [];
  const grid = [...sheet.rows]
    .sort(([left], [right]) => left - right)
    .map(([index, values]) => {
      const fields = values
        .map(({ value, formula, style, link }, i) => {
          const address = businessColumn(i + 1) + index;
          const formatting = style ? ` s="${styles[style]}"` : "";
          if (link) links.push({ ref: address, location: link });
          if (formula) {
            const kind = typeof value === "string" ? ' t="str"' : "";
            return `<c r="${address}"${formatting}${kind}><f>${xmlText(formula)}</f>${value !== undefined ? `<v>${xmlText(String(value))}</v>` : ""}</c>`;
          }
          if (typeof value === "string")
            return `<c r="${address}"${formatting} t="inlineStr"><is><t xml:space="preserve">${xmlText(value)}</t></is></c>`;
          if (typeof value === "number")
            return `<c r="${address}"${formatting}><v>${value}</v></c>`;
          return `<c r="${address}"${formatting}/>`;
        })
        .join("");
      return `<row r="${index}" ht="${index === 2 ? 23 : 14}" customHeight="1">${fields}</row>`;
    })
    .join("");
  const firstScrollable = `${businessColumn(sheet.frozenColumns ?? 0)}${(sheet.frozen ?? 0) + 1}`;
  const quadrant = sheet.frozenColumns ? "bottomRight" : "bottomLeft";
  const pane = sheet.frozen
    ? `<pane ${sheet.frozenColumns ? `xSplit="${sheet.frozenColumns}" ` : ""}ySplit="${sheet.frozen}" topLeftCell="${firstScrollable}" activePane="${quadrant}" state="frozen"/><selection pane="${quadrant}" activeCell="${firstScrollable}" sqref="${firstScrollable}"/>`
    : "";
  const max = Math.max(...sheet.rows.keys());
  const tableRange = `B7:${businessColumn(limits - (sheet.hidden?.length ?? 0))}${max}`;
  return `<worksheet xmlns="${sheetNS}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="A1:${businessColumn(limits)}${max}"/>
    <sheetViews><sheetView showGridLines="0" workbookViewId="0">${pane}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="14"/>
    <cols><col min="1" max="1" width="2.83203125" customWidth="1"/>${sheet.widths
      .map((width, index) => {
        const column = index + 2;
        return `<col min="${column}" max="${column}" width="${width}" customWidth="1"${sheet.hidden?.includes(column) ? ' hidden="1"' : ""}/>`;
      })
      .join(
        "",
      )}</cols><sheetData>${grid}</sheetData>${sheet.frozen ? `<autoFilter ref="${tableRange}"/>` : ""}${conditional}
    ${links.length ? `<hyperlinks>${links.map((link) => `<hyperlink ref="${link.ref}" location="${xmlText(link.location)}"/>`).join("")}</hyperlinks>` : ""}
    <pageMargins left="0.25" right="0.25" top="0.25" bottom="0.25" header="0" footer="0"/>
    <pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>`;
}

export async function businessWorkbook(
  input: BusinessManifest,
  data: BusinessData,
  english: boolean,
) {
  const word = (zh: string, en: string) => (english ? en : zh);
  const init = (
    name: string,
    title: string,
    widths: number[],
    frozen?: number,
    hidden?: number[],
  ): Sheet => ({ name, title, widths, frozen, hidden, rows: new Map() });
  const overview = init(
    word("毛利对账", "Gross profit"),
    input.title,
    [32, 20, 20, 20, 30],
  );
  const detail = init(
    word("门店商品", "Store and product"),
    word("门店与商品毛利拆解", "Gross profit by store and product"),
    [22, 16, 23, ...Array<number>(14).fill(16), 22, 19],
    7,
  );
  detail.frozenColumns = 4;
  const transactions = init(
    word("销售与退货", "Sales and returns"),
    word("销售、退货与单位成本出处", "Sales, returns and cost sources"),
    [14, 20, 17, 22, 15, 19, 16, 16, 16, 16, 16, 41, 15, 15],
    7,
    [14, 15],
  );
  const costs = init(
    word("单位成本", "Unit costs"),
    word("单位成本记录与修正", "Unit costs and corrections"),
    [14, 22, 17, 15, 18, 16, 41, 46],
    7,
  );
  row(
    overview,
    5,
    note(word(`金额单位 ${input.currency}`, `Amounts in ${input.currency}`)),
  );
  row(
    detail,
    5,
    note(
      word(
        "两期都有记录且净销量为正时，拆分销量、售价、成本。",
        "Volume, price and cost are split when both periods have positive net units.",
      ),
    ),
  );
  row(
    transactions,
    5,
    note(
      word(
        "退货金额与退货件数以负数计入。",
        "Refunds and returned units contribute with negative signs.",
      ),
    ),
  );
  row(
    costs,
    5,
    note(
      word(
        "修正值留空时沿用原值。支持编辑现有记录的单位成本。",
        "A blank correction uses the original cost. Edit the unit cost on an existing record.",
      ),
    ),
  );
  columns(overview, 7, [
    word("指标", "Metric"),
    input.baseline,
    input.current,
    word("变化", "Change"),
  ]);
  columns(detail, 7, [
    word("门店", "Store"),
    "SKU",
    word("商品", "Product"),
    ...[
      word("净销量", "Net units"),
      word("净销售额", "Net sales"),
      word("销售成本", "Cost of sales"),
      word("毛利", "Gross profit"),
    ].flatMap((title) => [
      `${input.baseline} ${title}`,
      `${input.current} ${title}`,
    ]),
    word("毛利变化", "Profit change"),
    word("销量影响", "Volume"),
    word("售价影响", "Price"),
    word("成本影响", "Cost"),
    word("单期商品", "One period"),
    word("剩余差额", "Remainder"),
    word("拆解范围", "Treatment"),
    word("对应明细", "Details"),
  ]);
  columns(transactions, 7, [
    word("月份", "Month"),
    word("门店", "Store"),
    "SKU",
    word("商品", "Product"),
    word("类型", "Type"),
    word("明细编号", "Record ID"),
    word("带符号数量", "Signed units"),
    word("净销售额", "Net sales"),
    word("单位成本", "Unit cost"),
    word("销售成本", "Cost of sales"),
    word("毛利", "Gross profit"),
    word("原表与行", "Source row"),
    word("门店商品编号", "Group ID"),
    word("缺失金额", "Missing cost"),
  ]);
  columns(costs, 7, [
    word("月份", "Month"),
    word("门店", "Store"),
    "SKU",
    word("原始成本", "Original cost"),
    word("修正成本", "Cost correction"),
    word("生效成本", "Effective cost"),
    word("原表与行", "Source row"),
    word("用户修正依据", "Correction source"),
  ]);

  const costRows = new Map<string, number>();
  const sourceRows = new Map(
    data.transactions.map((record, index) => [record, first + index]),
  );
  [...data.costs.entries()].forEach(([key, item], index) => {
    const at = first + index;
    costRows.set(key, at);
    const correction = item.correction;
    row(
      costs,
      at,
      cell(item.period),
      cell(item.store),
      cell(item.sku),
      cell(units(item.unitCost), "unitCost"),
      cell(correction && units(correction.unitCost), "costInput"),
      calc(
        `IF(F${at}<>"",IF(COUNT(F${at})=1,F${at},""),IF(COUNT(E${at})=1,E${at},""))`,
        units(correction?.unitCost ?? item.unitCost),
        "unitCost",
      ),
      cell(sourceLabel(item.position), "sourceText"),
      cell(correction?.quote),
    );
  });

  const summaryMoney = (col: string, subtotal: number, guard = false) => {
    const source = nameRef(detail.name) + range(col, data.groups.length);
    const sum = `ROUND(SUM(${source}),2)`;
    return calc(
      guard ? `IF(COUNT(${source})=${data.groups.length},${sum},"")` : sum,
      subtotal,
      "check",
    );
  };
  const transactionRange = (col: string) =>
    nameRef(transactions.name) + range(col, data.transactions.length);
  const buy = word("销售", "Sale"),
    refund = word("退货", "Return");
  const groupByRow = new Map(
    data.groups.flatMap((item, index) =>
      item.rows.flat().map((record) => [record, index + 1] as const),
    ),
  );
  data.transactions.forEach((item, index) => {
    const at = first + index;
    const cost = data.costs.get(item.costKey)!;
    const costRow = costRows.get(item.costKey)!;
    row(
      transactions,
      at,
      cell(item.period),
      cell(item.store),
      cell(item.sku),
      cell(item.name),
      cell(item.role === "sales" ? buy : refund),
      cell(item.id),
      cell(units(item.quantity), "quantity"),
      cell(money(item.revenue), "money"),
      {
        ...calc(
          nameRef(costs.name) + `G${costRow}`,
          units(cost.correction?.unitCost ?? cost.unitCost),
          "unitCost",
        ),
        link: nameRef(costs.name) + `B${costRow}`,
      },
      calc(
        `IF(COUNT(H${at},J${at})=2,ROUND(H${at}*J${at},2),"")`,
        money(item.cost),
      ),
      calc(
        `IF(COUNT(I${at},K${at})=2,ROUND(I${at}-K${at},2),"")`,
        money(item.revenue - item.cost),
      ),
      cell(sourceLabel(item.position), "sourceText"),
      cell(groupByRow.get(item)),
      calc(`IF(COUNT(K${at})=1,0,1)`, 0, "quantity"),
    );
  });
  data.groups.forEach((group, i) => {
    const at = first + i,
      groupNumber = i + 1;
    const scope = (period: "C" | "D") =>
      `${transactionRange("N")},${groupNumber},${transactionRange("B")},${nameRef(overview.name)}$${period}$7`;
    const base = scope("C"),
      current = scope("D");
    const sum = (column: string, criteria: string) =>
      `SUMIFS(${transactionRange(column)},${criteria})`;
    const calculated = (expression: string, amount: number) =>
      calc(
        `IF(COUNT(K${at}:L${at})=2,ROUND(${expression},2),"")`,
        money(amount),
      );
    const isComparable = `AND(E${at}>0,F${at}>0)`;
    const counts = `OR(COUNTIFS(${base})=0,COUNTIFS(${current})=0)`;
    const [prior, now] = [group.baseline, group.current];
    const link = sourceRows.get(group.rows[1][0] ?? group.rows[0][0]);
    row(
      detail,
      at,
      cell(group.store),
      cell(group.sku),
      cell(group.name),
      calc(sum("H", base), units(group.units[0]), "quantity"),
      calc(sum("H", current), units(group.units[1]), "quantity"),
      calc(`ROUND(${sum("I", base)},2)`, money(prior.revenue)),
      calc(`ROUND(${sum("I", current)},2)`, money(now.revenue)),
      calc(
        `IF(${sum("O", base)}=0,ROUND(${sum("K", base)},2),"")`,
        money(prior.cost),
      ),
      calc(
        `IF(${sum("O", current)}=0,ROUND(${sum("K", current)},2),"")`,
        money(now.cost),
      ),
      calc(
        `IF(COUNT(I${at})=1,ROUND(G${at}-I${at},2),"")`,
        money(prior.profit),
      ),
      calc(`IF(COUNT(J${at})=1,ROUND(H${at}-J${at},2),"")`, money(now.profit)),
      calculated(`L${at}-K${at}`, group.factors.change),
      calculated(
        `IF(${isComparable},(F${at}-E${at})*K${at}/E${at},0)`,
        group.factors.volume,
      ),
      calculated(
        `IF(${isComparable},H${at}-F${at}*G${at}/E${at},0)`,
        group.factors.price,
      ),
      calculated(
        `IF(${isComparable},F${at}*I${at}/E${at}-J${at},0)`,
        group.factors.cost,
      ),
      calculated(`IF(${counts},M${at},0)`, group.factors.singlePeriod),
      calculated(`M${at}-SUM(N${at}:Q${at})`, group.factors.remainder),
      cell(
        group.basis === "matched"
          ? word("两期可比", "Comparable")
          : group.basis === "single-period"
            ? word("仅一期有明细", "One period only")
            : word("净销量非正", "Nonpositive net units"),
        "sourceText",
      ),
      linked(
        word("查看明细", "View records"),
        nameRef(transactions.name) + `B${link}`,
      ),
    );
  });
  const [prior, now] = data.totals;
  const compare = (index: number, old: number, latest: number) =>
    calc(
      `IF(COUNT(C${index}:D${index})=2,ROUND(D${index}-C${index},2),"")`,
      money(latest - old),
    );
  row(
    overview,
    8,
    cell(word("净销售额", "Net sales")),
    summaryMoney("G", money(prior.revenue)),
    summaryMoney("H", money(now.revenue)),
    compare(8, prior.revenue, now.revenue),
  );
  row(
    overview,
    9,
    cell(word("销售成本", "Cost of sales")),
    summaryMoney("I", money(prior.cost), true),
    summaryMoney("J", money(now.cost), true),
    compare(9, prior.cost, now.cost),
  );
  row(
    overview,
    10,
    cell(word("毛利", "Gross profit")),
    summaryMoney("K", money(prior.profit), true),
    summaryMoney("L", money(now.profit), true),
    compare(10, prior.profit, now.profit),
  );
  const margin = (column: string, value: typeof prior) =>
    calc(
      `IF(AND(COUNT(${column}10)=1,${column}8<>0),${column}10/${column}8,"n.a.")`,
      value.revenue ? value.profit / value.revenue : "n.a.",
      "rate",
    );
  row(
    overview,
    11,
    note(word("毛利率", "Gross margin")),
    margin("C", prior),
    margin("D", now),
  );
  columns(overview, 13, [
    word("毛利变化拆解", "Gross profit variance"),
    word("影响金额", "Impact"),
  ]);
  const metrics: [string, string, string, number][] = [
    ["销量", "Volume", "N", data.factors.volume],
    ["售价", "Price", "O", data.factors.price],
    ["单位成本", "Unit cost", "P", data.factors.cost],
    ["单期商品", "One-period products", "Q", data.factors.singlePeriod],
    ["剩余差额", "Remainder", "R", data.factors.remainder],
  ];
  metrics.forEach(([zh, en, column, impact], index) =>
    row(
      overview,
      14 + index,
      cell(word(zh, en)),
      summaryMoney(column, money(impact), true),
    ),
  );
  row(
    overview,
    19,
    cell(word("因素合计", "Total impact")),
    calc(
      'IF(COUNT(C14:C18)=5,ROUND(SUM(C14:C18),2),"")',
      money(data.factors.change),
      "check",
    ),
  );
  row(
    overview,
    20,
    cell(word("拆解对账差额", "Bridge check")),
    calc('IF(COUNT(C19,E10)=2,ROUND(C19-E10,2),"")', 0, "check"),
  );
  const detailCheck = (
    period: "C" | "D",
    source: "I" | "K",
    summary: number,
  ) => {
    const result = `ROUND(${period}${summary}-SUMIFS(${transactionRange(source)},${transactionRange("B")},${period}$7),2)`;
    return calc(
      source === "K" ? `IF(COUNT(${period}${summary})=1,${result},"")` : result,
      0,
      "check",
    );
  };
  row(
    overview,
    21,
    cell(word("净销售额与明细差额", "Net sales detail check")),
    detailCheck("C", "I", 8),
    detailCheck("D", "I", 8),
  );
  row(
    overview,
    22,
    cell(word("销售成本与明细差额", "Cost of sales detail check")),
    detailCheck("C", "K", 9),
    detailCheck("D", "K", 9),
  );
  row(
    overview,
    24,
    linked(
      word("查看门店和商品拆解", "Open store and product detail"),
      nameRef(detail.name) + "B7",
    ),
    linked(
      word("查看原始明细出处", "Open transaction sources"),
      nameRef(transactions.name) + "B7",
    ),
  );

  const sheets = [overview, detail, transactions, costs];
  const file = new JSZip();
  const add = (name: string, content: string) =>
    file.file(
      name,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${content}`,
      { date: new Date("2000-01-01T00:00:00Z"), createFolders: false },
    );
  const types = [
    ["/xl/workbook.xml", `${workbookType}.sheet.main+xml`],
    ["/xl/styles.xml", `${workbookType}.styles+xml`],
    ...sheets.map((_, i) => [
      `/xl/worksheets/sheet${i + 1}.xml`,
      `${workbookType}.worksheet+xml`,
    ]),
  ];
  add(
    "[Content_Types].xml",
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${types.map(([name, type]) => `<Override PartName="${name}" ContentType="${type}"/>`).join("")}</Types>`,
  );
  add(
    "_rels/.rels",
    `<Relationships xmlns="${relationshipNS}"><Relationship Id="rId1" Type="${officeNS}officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );
  add(
    "xl/_rels/workbook.xml.rels",
    `<Relationships xmlns="${relationshipNS}">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${officeNS}worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="${officeNS}styles" Target="styles.xml"/></Relationships>`,
  );
  add(
    "xl/workbook.xml",
    `<workbook xmlns="${sheetNS}" xmlns:r="${officeNS.slice(0, -1)}"><bookViews><workbookView activeTab="0"/></bookViews><sheets>${sheets.map((sheet, i) => `<sheet name="${xmlText(sheet.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets><definedNames>${sheets
      .slice(1)
      .map(
        (sheet, i) =>
          `<definedName name="_xlnm.Print_Area" localSheetId="${i + 1}">${nameRef(sheet.name)}$A$1</definedName>`,
      )
      .join(
        "",
      )}</definedNames><calcPr calcId="191029" calcMode="autoNoTable" fullCalcOnLoad="1" iterate="1" iterateCount="100" iterateDelta="0.001"/></workbook>`,
  );
  add("xl/styles.xml", workbookStyles());
  const differences = `<conditionalFormatting sqref="C20:C22 D21:D22"><cfRule type="cellIs" dxfId="0" priority="1" operator="notEqual"><formula>0</formula></cfRule></conditionalFormatting>`;
  sheets.forEach((sheet, i) =>
    add(
      `xl/worksheets/sheet${i + 1}.xml`,
      sheetXML(sheet, i === 0 ? differences : ""),
    ),
  );
  return file.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
