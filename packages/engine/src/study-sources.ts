import path from "node:path";
import { realpath } from "node:fs/promises";
import type {
  StudyExcerpt,
  StudyPassage,
} from "../../contracts/src/study-workflow.ts";
import type { WorkflowEvidence } from "../../contracts/src/workbench-workflow.ts";
import {
  businessFileLimit,
  readBusinessTables,
  supportedBusinessFile,
  type BusinessError,
} from "./business-tables.ts";
import { wordBody, workflowFile, workflowPath } from "./workflow-evidence.ts";

export type StudyInputs = {
  cwd: string;
  selectedSources: { file: string; label: string }[];
  messages: string[];
  english: boolean;
};
type SourceKey = { file: string; sheet?: string } | { message: number };
type CheckedStudyFile = {
  root: string;
  file: WorkflowEvidence;
  outside: boolean;
};
const isReadable = (file: string) =>
  supportedBusinessFile(file) || /\.(docx|txt|md|markdown)$/iu.test(file);
export const studyText = (text: string) =>
  text.normalize("NFKC").replace(/\s+/gu, " ").trim();
const splitLines = (text: string) => text.replace(/\r\n?/gu, "\n").split("\n");
const columnIndex = (letters: string) =>
  [...letters].reduce(
    (value, letter) => 26 * value + letter.charCodeAt(0) - 64,
    0,
  ) - 1;
export const studyErrors =
  (english: boolean): BusinessError =>
  (zh, en, label) => {
    throw Error((english ? en : zh) + (label ? " · " + label : ""));
  };

export function studySources(input: StudyInputs) {
  const fail = studyErrors(input.english);
  const checked = new Map<string, CheckedStudyFile>();
  const cache = new Map<string, ReturnType<typeof load>>();

  async function load(requested: string) {
    const matches = input.selectedSources.filter(
      (item) => item.label === requested || item.file === requested,
    );
    if (new Set(matches.map((item) => item.file)).size > 1)
      return fail(
        "有重名材料，请选择具体附件。",
        "More than one selected document has that name. Specify the attachment path.",
        path.basename(requested),
      );
    const selected = matches[0];
    const file = selected?.file ?? requested;
    const label = selected?.label ?? path.basename(file);
    if (!isReadable(file))
      return fail(
        "请选择可读的 Excel、CSV、Word 或文本材料。",
        "Use a readable Excel, CSV, Word, or text source.",
        label,
      );
    const cwd = await realpath(input.cwd);
    const root = selected ? path.dirname(file) : cwd;
    const { resolved } = await workflowPath(root, file);
    const { data, evidence } = await workflowFile(
      root,
      file,
      businessFileLimit,
    );
    const relative = path.relative(cwd, resolved);
    const outside =
      relative === ".." ||
      relative.startsWith(".." + path.sep) ||
      path.isAbsolute(relative);
    const checkedFile: CheckedStudyFile = {
      root: outside ? path.dirname(resolved) : cwd,
      outside,
      file: {
        ...evidence,
        path: outside ? resolved : relative.split(path.sep).join("/"),
      },
    };
    if (supportedBusinessFile(file)) {
      return {
        label,
        checkedFile,
        tables: await readBusinessTables(file, data, fail),
      };
    }
    const word = /\.docx$/iu.test(file);
    const body = word
      ? await wordBody(data)
      : new TextDecoder("utf-8", { fatal: true }).decode(data);
    const unit: StudyExcerpt["unit"] = word ? "paragraph" : "line";
    return { label, checkedFile, unit, lines: splitLines(body) };
  }

  function open(key: SourceKey) {
    if ("message" in key) {
      const message = input.messages[key.message - 1];
      if (!message?.trim())
        return fail(
          "找不到这条用户消息。",
          "The referenced user message is unavailable.",
        );
      const unit = "line" as const;
      return Promise.resolve({
        label: (input.english ? "User message " : "用户消息 ") + key.message,
        unit,
        lines: splitLines(message),
      });
    }
    let openFile = cache.get(key.file);
    if (!openFile) {
      openFile = load(key.file);
      cache.set(key.file, openFile);
    }
    return openFile;
  }

  async function cite(passage: StudyPassage): Promise<StudyExcerpt> {
    const source = await open(passage);
    let excerpt: StudyExcerpt;
    let text: string | undefined;
    if ("tables" in source && source.tables) {
      if (passage.kind !== "file" || !passage.column)
        return fail(
          "表格出处需要标明单元格。",
          "A spreadsheet citation needs its cell.",
          source.label,
        );
      const table = source.tables.sheet(passage.sheet);
      const row = table.rows.find((item) => item.line === passage.at);
      const index = columnIndex(passage.column);
      text = row?.unresolved?.has(index) ? undefined : row?.cells[index];
      excerpt = {
        source: source.label,
        unit: "row",
        at: passage.at,
        sheet: table.name,
        column: passage.column,
        quote: passage.quote,
      };
    } else {
      if (passage.kind === "file" && (passage.column || passage.sheet))
        return fail(
          "文本出处使用行号或段落号。",
          "Text citations use a line or paragraph number.",
          source.label,
        );
      text = source.lines?.[passage.at - 1];
      excerpt = {
        source: source.label,
        unit: source.unit ?? "line",
        at: passage.at,
        quote: passage.quote,
      };
    }
    if (!text || !studyText(text).includes(studyText(passage.quote)))
      return fail(
        "在这个位置找不到引用的内容。",
        "The quoted text was not found at the supplied position.",
        source.label + " / " + passage.at,
      );
    if ("checkedFile" in source && source.checkedFile)
      checked.set(source.checkedFile.file.path, source.checkedFile);
    return excerpt;
  }

  async function read(
    key: SourceKey,
    from: number,
    limit: number,
    budget = 20_000,
  ) {
    const source = await open(key);
    let remaining = budget;
    if ("tables" in source && source.tables) {
      if (!("sheet" in key && key.sheet) && source.tables.names.length > 1)
        return { label: source.label, sheets: source.tables.names };
      const table = source.tables.sheet("sheet" in key ? key.sheet : undefined);
      const rows = [];
      const available = table.rows.filter((row) => row.line >= from);
      for (const row of available) {
        if (remaining < 200 || rows.length >= limit) break;
        const values = row.cells
          .slice(0, 50)
          .map((value) => value?.slice(0, 900) ?? "");
        const length = values.join("").length + values.length * 4;
        if (remaining < length && rows.length) break;
        remaining -= length;
        rows.push({ at: row.line, values });
      }
      return {
        label: source.label,
        unit: "row",
        sheet: table.name,
        rows,
        next: available[rows.length]?.line,
      };
    }
    const lines = [];
    for (
      let at = from;
      at <= (source.lines?.length ?? 0) &&
      lines.length < limit &&
      remaining > 80;
      at++
    ) {
      const text = source.lines![at - 1].slice(
        0,
        Math.min(1600, remaining - 20),
      );
      lines.push({ at, text });
      remaining -= text.length + 20;
    }
    const next = from + lines.length;
    return {
      label: source.label,
      unit: source.unit,
      lines,
      next: next <= (source.lines?.length ?? 0) ? next : undefined,
    };
  }

  return { cite, read, checked };
}

export function studySourceKeys(input: StudyInputs): SourceKey[] {
  const keys: SourceKey[] = input.selectedSources
    .filter((item) => isReadable(item.file))
    .slice(0, 12)
    .map((item) => ({
      file:
        input.selectedSources.filter((other) => item.label === other.label)
          .length === 1
          ? item.label
          : item.file,
    }));
  keys.push(
    ...input.messages.map((_, index) => ({ message: index + 1 })).slice(-6),
  );
  return keys;
}
