import { diagnosticText } from "../../../packages/contracts/src/diagnostic-text.ts";

const lineLimit = 8192;

/** Drain the utility process even when its unstructured output is private.
 * The production UI receives failures through the typed message channel.
 */
export function handleCoreStderr(
  stream: NodeJS.ReadableStream,
  packaged: boolean,
  report: (line: string) => void,
) {
  if (packaged) {
    stream.resume();
    return;
  }

  // A write can split a UTF-8 character, header or key. Only filter whole
  // lines. Drop the entire oversized line, including all later fragments.
  let pending = "";
  let overflow = false;
  function flush() {
    if (overflow) report("[oversized diagnostic omitted]");
    else {
      const safe = diagnosticText(pending).trim();
      if (safe) report(safe);
    }
    pending = "";
    overflow = false;
  }
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf("\n", start);
      const stop = end < 0 ? chunk.length : end;
      if (pending.length + stop - start > lineLimit) overflow = true;
      if (!overflow) pending += chunk.slice(start, stop);
      if (end < 0) break;
      flush();
      start = end + 1;
    }
  });
  stream.once("end", flush);
}
