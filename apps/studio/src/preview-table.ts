const previewRowLimit = 1000;
const previewColumnLimit = 100;

export function readDelimitedPreview(text: string, delimiter: "," | "\t") {
  const rows: string[][] = [];
  let row: string[] = [];
  let start = 0;
  let quoted = false;
  let afterQuote = false;
  let column = 0;
  let widest = 0;
  let truncated = false;
  let touched = false;

  function addField(end: number) {
    column++;
    if (row.length < previewColumnLimit) {
      const raw = text.slice(start, end);
      row.push(afterQuote ? raw.slice(1, -1).replaceAll('""', '"') : raw);
    } else truncated = true;
    afterQuote = false;
  }
  function addRow() {
    widest = Math.max(widest, row.length);
    rows.push(row);
    row = [];
    column = 0;
    touched = false;
  }
  for (let i = 0; i < text.length; i++) {
    if (rows.length === previewRowLimit) {
      truncated = true;
      break;
    }
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') i++;
        else {
          quoted = false;
          afterQuote = true;
        }
      }
      continue;
    }
    if (char === delimiter || char === "\n" || char === "\r") {
      addField(i);
      if (char !== delimiter) {
        addRow();
        if (char === "\r" && text[i + 1] === "\n") i++;
      } else touched = true;
      start = i + 1;
    } else if (i === start && char === '"') {
      quoted = true;
      touched = true;
    } else if (afterQuote || char === '"') {
      return null;
    } else touched = true;
  }
  if (quoted) return null;
  if (rows.length < previewRowLimit && (touched || column || afterQuote)) {
    addField(text.length);
    addRow();
  }
  return { rows, columns: widest, truncated };
}
