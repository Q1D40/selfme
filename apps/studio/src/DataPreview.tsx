import { useMemo, useState, type ReactNode } from "react";
import { parseAllDocuments } from "yaml";
import { useT } from "./localization.tsx";
import { DesignIcon } from "./DesignIcon.tsx";
import { readDelimitedPreview } from "./preview-table.ts";

export type DataFormat =
  "csv" | "tsv" | "json" | "jsonl" | "ndjson" | "yaml" | "yml";

function structured(text: string, format: DataFormat): unknown {
  if (format === "json") return JSON.parse(text);
  if (format === "jsonl" || format === "ndjson")
    return text
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line));
  const docs = parseAllDocuments(text);
  if (docs.some((document) => document.errors.length)) throw Error();
  const values = docs.map((document) => document.toJS({ maxAliasCount: 20 }));
  return values.length === 1 ? values[0] : values;
}

function displayValue(value: unknown): string {
  return typeof value === "string" ? JSON.stringify(value) : String(value);
}

function TreeBranch({
  name,
  value,
  depth = 0,
}: {
  name?: string;
  value: unknown;
  depth?: number;
}) {
  const tr = useT();
  const [open, setOpen] = useState(depth === 0);
  const children = value !== null && typeof value === "object";
  if (!children)
    return (
      <div className="resource-tree-leaf">
        {name !== undefined && <span>{name}</span>}
        <code>{displayValue(value)}</code>
      </div>
    );
  const keys = Object.keys(value).slice(0, 240);
  const size = Array.isArray(value) ? value.length : keys.length;
  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="resource-tree-branch"
    >
      <summary>
        {name !== undefined && <span>{name}</span>}
        <small>{Array.isArray(value) ? `[${size}]` : "{…}"}</small>
      </summary>
      {open && depth < 24 && (
        <div>
          {keys.map((key) => (
            <TreeBranch
              key={key}
              name={key}
              value={(value as Record<string, unknown>)[key]}
              depth={depth + 1}
            />
          ))}
          {keys.length >= 240 && <small>{tr("仅显示此层的前 240 项。")}</small>}
        </div>
      )}
      {open && depth >= 24 && <small>{tr("更多层级可在原文中查看。")}</small>}
    </details>
  );
}

function matches(value: unknown, query: string) {
  const result: { path: string; value: string }[] = [];
  const seen = new WeakSet<object>();
  let visited = 0;
  function visit(next: unknown, key: string, path: string, depth: number) {
    if (++visited > 50000 || result.length >= 200 || depth > 100) return;
    if (next !== null && typeof next === "object") {
      if (key.toLowerCase().includes(query))
        result.push({ path, value: Array.isArray(next) ? "[…]" : "{…}" });
      if (seen.has(next)) return;
      seen.add(next);
      for (const [child, entry] of Object.entries(next)) {
        if (visited >= 50000 || result.length >= 200) break;
        visit(entry, child, path ? `${path} › ${child}` : child, depth + 1);
      }
    } else {
      const content = displayValue(next);
      if (
        key.toLowerCase().includes(query) ||
        content.toLowerCase().includes(query)
      )
        result.push({ path, value: content });
    }
  }
  visit(value, "", "", 0);
  return result;
}

export default function DataPreview({
  format,
  content,
  truncated,
  raw,
}: {
  format: DataFormat;
  content: string;
  truncated: boolean;
  raw?: ReactNode;
}) {
  const tr = useT();
  const table = format === "csv" || format === "tsv";
  const [original, setOriginal] = useState(false);
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(150);
  const needle = query.trim().toLowerCase();
  const parsed = useMemo(() => {
    if (truncated) return null;
    try {
      if (format === "csv" || format === "tsv") {
        const data = readDelimitedPreview(
          content,
          format === "csv" ? "," : "\t",
        );
        return data && { table: data };
      }
      return { value: structured(content, format) };
    } catch {
      return null;
    }
  }, [format, content, truncated]);
  const matchList = useMemo(
    () =>
      parsed && "value" in parsed && needle
        ? matches(parsed.value, needle)
        : [],
    [needle, parsed],
  );
  const visibleRows = useMemo(
    () =>
      (parsed?.table?.rows ?? []).flatMap((cells, index) =>
        !needle || cells.some((cell) => cell.toLowerCase().includes(needle))
          ? [{ index, cells }]
          : [],
      ),
    [needle, parsed],
  );
  if (!parsed)
    return (
      <>
        <p className="resource-inline-note">
          {tr(
            !raw
              ? "此表格暂时无法预览。"
              : truncated
                ? "文件较大，已显示原文预览。"
                : "文件格式有误，已显示原文。",
          )}
        </p>
        {raw}
      </>
    );
  return (
    <>
      <div className="resource-view-tools">
        {raw && (
          <div
            className="resource-mode-switch"
            role="group"
            aria-label={tr("阅读方式")}
          >
            <button
              type="button"
              aria-pressed={!original}
              onClick={() => setOriginal(false)}
            >
              {tr(table ? "表格" : "结构")}
            </button>
            <button
              type="button"
              aria-pressed={original}
              onClick={() => setOriginal(true)}
            >
              {tr("原文")}
            </button>
          </div>
        )}
        {!original && (
          <label className="resource-find-field">
            <DesignIcon name="search" />
            <input
              type="search"
              aria-label={tr("查找内容")}
              placeholder={tr("查找内容")}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setShown(150);
              }}
            />
          </label>
        )}
      </div>
      {original ? (
        raw
      ) : parsed.table ? (
        <>
          <div
            className="resource-data-scroll"
            tabIndex={0}
            aria-label={tr("表格")}
          >
            <table className="resource-data-table">
              <tbody>
                {visibleRows.slice(0, shown).map(({ index, cells }) => (
                  <tr key={index}>
                    <th scope="row">{index + 1}</th>
                    {Array.from(
                      { length: parsed.table!.columns },
                      (_, column) => (
                        <td key={column}>{cells[column] ?? ""}</td>
                      ),
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {!visibleRows.length && (
              <p className="resource-inline-note">
                {tr(needle ? "未找到匹配内容" : "文件为空")}
              </p>
            )}
          </div>
          {shown < visibleRows.length && (
            <button
              type="button"
              className="collaboration-link resource-show-more"
              onClick={() => setShown(shown + 150)}
            >
              {tr("显示更多")}
            </button>
          )}
          {parsed.table.truncated && (
            <p className="resource-inline-note">
              {tr("表格预览最多显示 1,000 行和 100 列。")}
            </p>
          )}
        </>
      ) : needle ? (
        <div className="resource-tree-matches">
          {matchList.map((match, index) => (
            <div className="resource-tree-leaf" key={index}>
              <span>{match.path}</span>
              <code>{match.value}</code>
            </div>
          ))}
          {!matchList.length && (
            <p className="resource-inline-note">{tr("未找到匹配内容")}</p>
          )}
          {matchList.length >= 200 && (
            <p className="resource-inline-note">
              {tr("已显示前 200 项结果。")}
            </p>
          )}
        </div>
      ) : (
        <div className="resource-tree">
          <TreeBranch value={parsed.value} />
        </div>
      )}
    </>
  );
}
