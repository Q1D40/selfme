import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** RFC-style delimited text. Values stay strings; quoted line breaks are retained. */
export function parseDelimited(text, delimiter = ",") {
  if (![",", "\t", ";", "|"].includes(delimiter))
    throw Error("Delimiter must be comma, tab, semicolon or pipe.");
  text = text.replace(/^\uFEFF/, "");
  const rows = [];
  let row = [],
    cell = "",
    quoted = false,
    closed = false,
    active = false;
  function endCell() {
    row.push(cell);
    cell = "";
    closed = false;
  }
  function endRow() {
    endCell();
    if (row.length > 1024) throw Error("More than 1024 columns.");
    rows.push(row);
    row = [];
    active = false;
    if (rows.length > 200001) throw Error("More than 200000 data records.");
  }
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    active = true;
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else cell += char;
      continue;
    }
    if (char === delimiter) {
      endCell();
      continue;
    }
    if (char === "\r" || char === "\n") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      endRow();
      continue;
    }
    if (closed)
      throw Error(`Unexpected character after closing quote at offset ${i}.`);
    if (char === '"') {
      if (cell) throw Error(`Quote inside an unquoted value at offset ${i}.`);
      quoted = true;
    } else cell += char;
  }
  if (quoted) throw Error("Unclosed quoted value.");
  if (active || row.length || cell || closed) endRow();
  return rows;
}

export function encodeDelimited(rows, delimiter = ",") {
  if (![",", "\t", ";", "|"].includes(delimiter))
    throw Error("Invalid delimiter.");
  return (
    rows
      .map((row) =>
        row
          .map((value) => {
            const text = String(value ?? "");
            return /["\r\n]/.test(text) || text.includes(delimiter)
              ? '"' + text.replaceAll('"', '""') + '"'
              : text;
          })
          .join(delimiter),
      )
      .join("\r\n") + "\r\n"
  );
}

export function profileTable(rows) {
  if (!rows.length) throw Error("The table is empty.");
  const [header, ...records] = rows;
  const ragged = records.flatMap((row, i) =>
    row.length === header.length ? [] : [i + 2],
  );
  if (ragged.length)
    throw Error(
      `Inconsistent column count at records ${ragged.slice(0, 10).join(", ")}.`,
    );
  return {
    records: records.length,
    emptyRecords: records.filter((row) => row.every((v) => v === "")).length,
    columns: header.map((name, index) => {
      const values = records.map((row) => row[index]);
      const present = values.filter((v) => v !== "");
      const unique = new Set();
      let distinctTruncated = false;
      for (const v of present) {
        if (unique.size < 10000) unique.add(v);
        else if (!unique.has(v)) distinctTruncated = true;
      }
      // Identifiers such as 001 and integers outside IEEE-754's exact range
      // remain text. No dates, decimal separators or null spellings are guessed.
      const numeric = present.filter((v) => {
        if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(v))
          return false;
        const n = Number(v);
        return Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER;
      });
      const numbers = numeric.map(Number);
      return {
        index,
        name,
        duplicateName: header.filter((v) => v === name).length > 1,
        missing: values.length - present.length,
        whitespaceValues: present.filter((v) => v !== v.trim()).length,
        distinct: unique.size,
        distinctTruncated,
        numericCandidates: numbers.length,
        ...(numbers.length
          ? {
              min: numbers.reduce((a, b) => Math.min(a, b)),
              max: numbers.reduce((a, b) => Math.max(a, b)),
            }
          : {}),
        expressionPrefixes: present.filter((v) =>
          /^[=+\-@]/.test(v.trimStart()),
        ).length,
      };
    }),
    notes: [
      "Missing means an empty string; NA, null and 0 remain values.",
      "Numeric candidates are observations, not a conversion or a field type.",
      "Expression prefixes can include legitimate negative numbers; review before spreadsheet export.",
      "No source values or files were changed. Distinct counts stop growing at 10000.",
    ],
  };
}

async function main(args) {
  if (!args.length || args.includes("--help")) {
    console.log(
      "node table_profile.mjs FILE [--delimiter comma|tab|semicolon|pipe] [--encoding utf-8|utf-16le|gb18030]\nPrints a read-only JSON profile. Maximum 32 MiB and 200000 records. Exports parseDelimited/encodeDelimited/profileTable for task-specific transformations.",
    );
    return;
  }
  const file = args.shift();
  let delimiter = path.extname(file).toLowerCase() === ".tsv" ? "\t" : ",",
    encoding = "utf-8";
  while (args.length) {
    const flag = args.shift(),
      value = args.shift();
    if (
      flag === "--delimiter" &&
      { comma: ",", tab: "\t", semicolon: ";", pipe: "|" }[value]
    )
      delimiter = { comma: ",", tab: "\t", semicolon: ";", pipe: "|" }[value];
    else if (
      flag === "--encoding" &&
      ["utf-8", "utf-16le", "gb18030"].includes(value)
    )
      encoding = value;
    else throw Error(`Unsupported option: ${flag}.`);
  }
  const info = await stat(file);
  if (!info.isFile() || info.size > 32 * 1024 * 1024)
    throw Error("Input must be a regular file of at most 32 MiB.");
  const text = new TextDecoder(encoding, { fatal: true }).decode(
    await readFile(file),
  );
  if (text.includes("\0"))
    throw Error("Input contains NUL; check the encoding.");
  console.log(
    JSON.stringify(
      {
        source: path.resolve(file),
        encoding,
        ...profileTable(parseDelimited(text, delimiter)),
      },
      null,
      2,
    ),
  );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
)
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
