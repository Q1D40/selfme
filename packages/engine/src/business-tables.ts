import path from "node:path";
import { DomUtils, parseDocument } from "htmlparser2";
import { fromBufferPromise } from "yauzl";
import { delimitedRows } from "./workflow-evidence.ts";

export const businessFileLimit = 12 * 1024 ** 2;
export const supportedBusinessFile = (name: string) =>
  /\.(?:csv|tsv|xlsx)$/iu.test(name);
export type TableRow = {
  line: number;
  cells: string[];
  unresolved?: Set<number>;
};
type Sheet = { name?: string; rows: TableRow[] };
type Tables = {
  names: string[];
  date1904: boolean;
  sheet: (name?: string) => Sheet;
};
export type BusinessError = (zh: string, en: string, detail?: string) => never;

const xml = (body: string) => parseDocument(body, { xmlMode: true });
type Parent = Pick<ReturnType<typeof xml>, "children">;
const tag = (node: { name: string }, name: string) =>
  node.name.split(":").at(-1) === name;
const named = (parent: Parent, name: string) =>
  DomUtils.findAll((node) => tag(node, name), parent.children);
type Tag = ReturnType<typeof named>[number];
const children = (parent: Parent, name: string) =>
  parent.children.filter(
    (node): node is Tag => "attribs" in node && tag(node, name),
  );
const value = (parent: Parent, name: string) =>
  children(parent, name).map(DomUtils.textContent).join("");
const textRuns = (parent: Parent) =>
  [
    ...children(parent, "t"),
    ...children(parent, "r").flatMap((run) => children(run, "t")),
  ]
    .map(DomUtils.textContent)
    .join("");

export function businessColumn(index: number): string {
  let result = "";
  for (
    let position = index + 1;
    position > 0;
    position = Math.floor((position - 1) / 26)
  )
    result = String.fromCharCode(65 + ((position - 1) % 26)) + result;
  return result;
}

async function workbookParts(data: Buffer, fail: BusinessError) {
  const archive = await fromBufferPromise(data, { autoClose: false }).catch(
    () =>
      fail("无法读取此 Excel 文件", "This Excel workbook could not be read"),
  );
  const parts = new Map<string, string>();
  const textDecoder = new TextDecoder("utf-8", { fatal: true });
  let total = 0;
  try {
    if (archive.entryCount > 2500)
      fail("Excel 文件部件过多", "The workbook has too many parts");
    for await (const entry of archive.eachEntry()) {
      if (
        !/^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/u.test(
          entry.fileName,
        )
      )
        continue;
      total += entry.uncompressedSize;
      if (
        entry.isEncrypted() ||
        entry.uncompressedSize > 14 * 1024 ** 2 ||
        total > 48 * 1024 ** 2 ||
        parts.has(entry.fileName)
      )
        fail(
          "Excel 文件加密、过大或部件重复",
          "The workbook is encrypted, too large or contains duplicate parts",
        );
      const stream = await archive.openReadStreamPromise(entry);
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(Buffer.from(chunk));
      parts.set(entry.fileName, textDecoder.decode(Buffer.concat(chunks)));
    }
  } finally {
    archive.close();
  }
  return parts;
}

function worksheet(
  content: string,
  shared: string[],
  fail: BusinessError,
): TableRow[] {
  const parsed = xml(content);
  const body = named(parsed, "sheetData")[0];
  if (!body)
    fail("工作表缺少单元格数据", "The worksheet contains no grid data");
  let last = 0;
  const rows: TableRow[] = [];
  for (const entry of children(body, "row")) {
    const line = Number(entry.attribs.r || last + 1);
    if (!Number.isSafeInteger(line) || line <= last || line > 1_048_576)
      fail("工作表行号无效", "The worksheet has invalid row numbers");
    last = line;
    const row: TableRow = { line, cells: [] };
    let index = -1;
    for (const node of children(entry, "c")) {
      const address = node.attribs.r;
      if (address) {
        const match = /^([A-Z]{1,3})(\d+)$/u.exec(address);
        if (!match || Number(match[2]) !== line)
          fail(
            "工作表的单元格坐标无效",
            "The worksheet has an invalid cell address",
            address,
          );
        const column =
          [...match[1]].reduce(
            (n, letter) => n * 26 + letter.charCodeAt(0) - 64,
            0,
          ) - 1;
        if (column <= index || column >= 16_384)
          fail(
            "工作表的列坐标无效",
            "The worksheet has an invalid column address",
            address,
          );
        index = column;
      } else index++;
      const type = node.attribs.t;
      let answer = value(node, "v");
      if (type === "inlineStr")
        answer = children(node, "is").map(textRuns).join("");
      if (type === "s") {
        const index = /^\d+$/u.test(answer) ? Number(answer) : -1;
        if (shared[index] === undefined)
          fail(
            "工作表包含无法读取的文本单元格",
            "The worksheet contains an unreadable shared string",
            address,
          );
        answer = shared[index];
      }
      if (type === "e" || (children(node, "f").length && !answer)) {
        row.unresolved ??= new Set();
        row.unresolved.add(index);
      }
      if (answer) row.cells[index] = answer;
    }
    if (row.cells.some((cell) => !!cell?.trim()) || row.unresolved?.size)
      rows.push(row);
  }
  return rows;
}

export async function readBusinessTables(
  name: string,
  data: Buffer,
  fail: BusinessError,
): Promise<Tables> {
  if (!supportedBusinessFile(name))
    return fail(
      "请选择 Excel、CSV 或 TSV 数据表",
      "Choose an XLSX, CSV or TSV source",
      name,
    );
  if (!/\.xlsx$/iu.test(name)) {
    const body = new TextDecoder("utf-8", { fatal: true }).decode(data);
    const rows = delimitedRows(
      body.replace(/^\uFEFF/u, ""),
      /\.tsv$/iu.test(name) ? "\t" : ",",
    );
    return {
      date1904: false,
      names: [],
      sheet: (selected) =>
        selected
          ? fail(
              "文本表格没有工作表名称",
              "A delimited file has no sheet name",
              name,
            )
          : { rows },
    };
  }
  const parts = await workbookParts(data, fail);
  const workbook = parts.get("xl/workbook.xml");
  const relationships = parts.get("xl/_rels/workbook.xml.rels");
  if (!workbook || !relationships)
    return fail(
      "Excel 缺少工作表索引",
      "The workbook has no worksheet index",
      name,
    );
  const index = xml(workbook);
  const targets = new Map(
    named(xml(relationships), "Relationship")
      .filter(
        (node) =>
          node.attribs.Type?.endsWith("/worksheet") &&
          node.attribs.TargetMode !== "External",
      )
      .map((node) => [node.attribs.Id, node.attribs.Target]),
  );
  const sheets = new Map(
    named(index, "sheet").map((node) => [
      node.attribs.name,
      targets.get(node.attribs["r:id"]),
    ]),
  );
  const shared = parts.get("xl/sharedStrings.xml");
  const strings = shared ? named(xml(shared), "si").map(textRuns) : [];
  const names = [...sheets.keys()];
  const date1904 = /^(1|true)$/iu.test(
    named(index, "workbookPr")[0]?.attribs.date1904 ?? "",
  );
  return {
    names,
    date1904,
    sheet(selected) {
      if (!selected && names.length !== 1)
        return fail("请选择具体工作表", "Choose a specific worksheet", name);
      const sheet = selected ?? names[0];
      const target = sheets.get(sheet);
      const part =
        target &&
        (target.startsWith("/")
          ? target.slice(1)
          : path.posix.normalize(path.posix.join("xl", target)));
      const contents = part && parts.get(part);
      if (!part || !contents || !part.startsWith("xl/worksheets/"))
        return fail(
          "未找到可读的工作表",
          "The requested worksheet is unavailable",
          sheet,
        );
      return { name: sheet, rows: worksheet(contents, strings, fail) };
    },
  };
}

export async function spreadsheetPreview(title: string, buffer: Buffer) {
  const tables = await readBusinessTables(title, buffer, (_zh, en) => {
    throw Error(en);
  });
  const name = tables.names[0];
  const sheet = tables.sheet(name);
  const rows = sheet.rows.slice(0, 120);
  if (!rows.length) throw Error("Empty workbook");
  const firstColumn = Math.min(
    ...rows.flatMap((row) => {
      const first = row.cells.findIndex((value) => !!value?.trim());
      return first === -1 ? [] : [first];
    }),
  );
  if (!Number.isFinite(firstColumn))
    throw Error("Workbook has no readable values");
  const content = rows
    .map((row) =>
      Array.from(
        row.cells.slice(firstColumn, firstColumn + 32),
        (value) =>
          '"' + (value ?? "").slice(0, 1600).replaceAll('"', '""') + '"',
      ).join(","),
    )
    .join("\n");
  return {
    content,
    tableSheet: {
      name,
      limited:
        tables.names.length > 1 ||
        sheet.rows.length > rows.length ||
        rows.some((row) => row.cells.length > firstColumn + 32),
    },
  };
}
