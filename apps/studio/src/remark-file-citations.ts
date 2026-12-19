import { parse, postprocess, preprocess } from "micromark";
import { gfm } from "micromark-extension-gfm";
import type { Plugin } from "unified";
import type {} from "remark-parse";
import type { State, Tokenizer } from "micromark-util-types";
import type { Root } from "mdast";
import type { ChatAttachment } from "./ComposerAttachments.tsx";
import { citationFileName, citedFileIndex } from "./reply-file-sources.ts";

const marker = ":codex-file-citation{";
declare module "micromark-util-types" {
  interface TokenTypeMap {
    selfmeFileCitation: "selfmeFileCitation";
  }
}

// Consume the directive as one inline token, including Markdown punctuation in
// filenames. The Markdown parser already keeps fenced and inline code literal.
const tokenize: Tokenizer = function (effects, ok, nok) {
  let length = 0,
    quote = 0,
    escaped = false;
  const prefix: State = (code) => {
    if (code !== marker.charCodeAt(length)) return nok(code);
    if (length === 0) effects.enter("selfmeFileCitation");
    effects.consume(code);
    return ++length === marker.length ? attributes : prefix;
  };
  const attributes: State = (code) => {
    if (code === null) {
      effects.exit("selfmeFileCitation");
      return ok(code);
    }
    if (code < 0 || ++length > 16384) return nok(code);
    effects.consume(code);
    if (escaped) escaped = false;
    else if (quote) {
      if (code === 92) escaped = true;
      else if (code === quote) quote = 0;
    } else if (code === 34 || code === 39) quote = code;
    else if (code === 125) {
      effects.exit("selfmeFileCitation");
      return ok;
    }
    return attributes;
  };
  return prefix;
};

function pathAttribute(raw: string) {
  if (!raw.endsWith("}")) return;
  const attrs = raw.slice(marker.length, -1);
  const attribute =
    /\s*([\w-]+)\s*=\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^\s}"']+))\s*/gy;
  let path: string | undefined;
  while (attribute.lastIndex < attrs.length) {
    const match = attribute.exec(attrs);
    if (!match) return;
    if (match[1] === "path") {
      const value: string = match[2] ?? match[3] ?? match[4];
      // Both literal Windows paths and JSON-escaped filenames occur in replies.
      const literalUNC = /^\\\\[^\\]/.test(value);
      path = value.replace(/\\(["'\\])/g, "$1");
      if (literalUNC) path = "\\" + path;
    }
  }
  return path;
}

// Keep the original Markdown, including literal examples inside code. Only
// replace the same inline transport directives that the reader renders as files.
export function replyActionText(text: string) {
  if (!text.includes(marker)) return text;
  const parser = parse({ extensions: [gfm(), { text: { 58: { tokenize } } }] });
  const events = postprocess(
    parser.document().write(preprocess()(text, undefined, true)),
  );
  let result = "",
    offset = 0;
  for (const [event, token] of events) {
    if (event !== "enter" || token.type !== "selfmeFileCitation") continue;
    const path = pathAttribute(
      text.slice(token.start.offset, token.end.offset),
    );
    result +=
      text.slice(offset, token.start.offset) +
      (path ? citationFileName(path) : "");
    offset = token.end.offset;
  }
  return result + text.slice(offset);
}

export const remarkFileCitations: Plugin<[readonly ChatAttachment[]], Root> =
  function (files) {
    const data = this.data();
    (data.micromarkExtensions ??= []).push({ text: { 58: { tokenize } } });
    (data.fromMarkdownExtensions ??= []).push({
      enter: {
        selfmeFileCitation(token) {
          const raw = this.sliceSerialize(token);
          // Hide unfinished metadata while the reply is streaming.
          const path = pathAttribute(raw);
          const label = path ? citationFileName(path) : "";
          const index = path ? citedFileIndex(path, files) : -1;
          if (
            index === -1 ||
            this.stack.some(
              (node) => node.type === "link" || node.type === "linkReference",
            )
          ) {
            this.enter({ type: "text", value: label }, token);
          } else {
            this.enter(
              {
                type: "link",
                url: "#message-file-source",
                children: [{ type: "text", value: label }],
                data: { hProperties: { dataMessageFileSource: index } },
              },
              token,
            );
          }
        },
      },
      exit: {
        selfmeFileCitation(token) {
          this.exit(token);
        },
      },
    });
  };
