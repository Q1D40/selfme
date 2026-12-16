import { parse, postprocess, preprocess } from "micromark";
import { gfm } from "micromark-extension-gfm";

const extensions = [gfm()];
const scopes = {
  atxHeading: "hljs-section",
  setextHeading: "hljs-section",
  strong: "hljs-strong",
  emphasis: "hljs-emphasis",
  strikethrough: "markdown-strike",
  codeText: "hljs-code",
  codeFencedFence: "hljs-punctuation",
  codeFencedFenceInfo: "hljs-meta",
  blockQuoteMarker: "hljs-quote",
  listItemPrefix: "hljs-bullet",
  thematicBreak: "hljs-punctuation",
  tableHeader: "hljs-strong",
  tableCellDivider: "hljs-punctuation",
  tableDelimiterRow: "hljs-punctuation",
  labelText: "hljs-string",
  resourceDestination: "hljs-link",
  definitionLabel: "hljs-symbol",
  definitionDestination: "hljs-link",
  autolink: "hljs-link",
  literalAutolink: "hljs-link",
  htmlFlowData: "hljs-tag",
  htmlTextData: "hljs-tag",
  characterReference: "hljs-literal",
};

// Highlight each fence as one program so multiline comments and strings survive.
// Only its code tokens are replaced; quote prefixes, indents and fences stay in the source.
function fencedTokens(source, events, highlightCode) {
  const embedded = new Map();
  let language = "";
  let parts = [];
  for (const [event, token] of events) {
    if (event === "enter") {
      if (token.type === "codeFencedFenceInfo") {
        language = source.slice(token.start.offset, token.end.offset);
      } else if (language && token.type === "codeFlowValue") {
        parts.push(token);
      }
    } else if (token.type === "codeFenced") {
      if (parts.length) {
        const first = parts[0].start.line;
        const lines = Array(parts.at(-1).start.line - first + 1).fill("");
        for (const part of parts) {
          lines[part.start.line - first] = source.slice(
            part.start.offset,
            part.end.offset,
          );
        }
        const highlighted = highlightCode(lines.join("\n"), language);
        for (const part of parts)
          embedded.set(part, highlighted[part.start.line - first]);
      }
      language = "";
      parts = [];
    }
  }
  return embedded;
}

export function markdownSourceLines(value, highlightCode) {
  const events = postprocess(
    parse({ extensions })
      .document()
      .write(preprocess()(value, undefined, true)),
  );
  // The tokenizer skips an initial BOM when assigning offsets. Keep it in the displayed source.
  const bom = value.startsWith("\uFEFF");
  const source = bom ? value.slice(1) : value;
  const lines = [bom ? [{ text: "\uFEFF", classes: "" }] : []];
  const embedded = fencedTokens(source, events, highlightCode);
  const stack = [];
  let cursor = 0;

  function flush(end) {
    if (end <= cursor) return;
    const chunks = source.slice(cursor, end).split("\n");
    const classes = stack.at(-1) ?? "";
    for (const [index, text] of chunks.entries()) {
      if (index) lines.push([]);
      if (text) lines.at(-1).push({ text, classes });
    }
    cursor = end;
  }

  for (const [event, token] of events) {
    if (event === "enter" && embedded.has(token)) {
      flush(token.start.offset);
      for (const piece of embedded.get(token)) lines.at(-1).push(piece);
      cursor = token.end.offset;
    } else if (scopes[token.type]) {
      if (event === "enter") {
        flush(token.start.offset);
        stack.push(scopes[token.type]);
      } else {
        flush(token.end.offset);
        stack.pop();
      }
    }
  }
  flush(source.length);
  return lines;
}
