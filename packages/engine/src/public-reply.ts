const thinkingPrefix = "<thinking";
const internalEnvelopes = [
  { open: "<thinking>", close: "</thinking>" },
  { open: "<think>", close: "</think>" },
  { open: "<conversation-history>", close: "</conversation-history>" },
  { open: "<current_task>", close: "</current_task>" },
];
const afterEnvelope = (text: string) => text.replace(/^(?:[ \t]*\r?\n)+/, "");
const answerOpen = "<final>";
const answerClose = "</final>";

function unwrapAnswer(text: string, inProgress: boolean) {
  const leading = text.trimStart();
  if (!leading.startsWith(answerOpen)) {
    const unfinished =
      leading === answerOpen.slice(0, -1) ||
      (!!leading && inProgress && answerOpen.startsWith(leading));
    return { text: unfinished ? "" : text, unfinished };
  }
  const end = leading.lastIndexOf(answerClose);
  return end === -1
    ? { text: "", unfinished: true }
    : {
        text:
          afterEnvelope(leading.slice(answerOpen.length, end)) +
          leading.slice(end + answerClose.length),
        unfinished: false,
      };
}

function openingEnvelope(text: string, inProgress = false) {
  for (const { open, close } of internalEnvelopes) {
    if (text.startsWith(open)) return { length: open.length, close };
    if (inProgress && open.startsWith(text)) return "pending" as const;
    if (text === open.slice(0, -1)) return { length: text.length, close };
  }
  if (!text.startsWith(thinkingPrefix)) return null;

  // Some replies omit '>' altogether and put the first word next to
  // the marker. Preserve longer element names when they form actual markup.
  const name = /^<thinking[\p{L}\p{N}_.:-]+/u.exec(text)?.[0];
  if (name) {
    const tail = text.slice(name.length);
    if (/^\s*(?:\/?>)|^\s+[A-Za-z_:][\w:.-]*\s*=/.test(tail)) return null;
    if (inProgress && /^(?:\s*\/?|\s+[A-Za-z_:][\w:.-]*\s*)$/.test(tail))
      return "pending" as const;
  }
  return { length: thinkingPrefix.length, close: "</thinking>" };
}

function withoutLeadingEnvelope(text: string, inProgress: boolean): string {
  let reply = text;
  for (;;) {
    const leading = reply.trimStart();
    const opener = openingEnvelope(leading, inProgress);
    if (opener === "pending") return "";
    if (!opener) return reply;
    const end = leading.indexOf(opener.close, opener.length);
    if (end === -1) return "";
    reply = afterEnvelope(leading.slice(end + opener.close.length));
  }
}

const browserCompletionPrefix = '::browser-complete{title="';
const browserCompletion =
  /^::browser-complete\{title="(?:[^"\\\r]|\\.)*"\}[ \t]*$/;
const unfinishedTitle = /^(?:[^"\\\r]|\\.)*(?:\\|")?$/;
// Clients can leak the tool template with ASCII or full-width bars, or
// provide only its closing tags. None of these tags is a tool request here.
const toolTag =
  /<(\/?)[|｜]{1,2}DSML[|｜]{1,2}[ \t]*(tool_calls|function_calls|calls|invoke|parameter)(?=[ \t/>]|$)[^>\r\n]*>?/g;
const partialToolTag =
  /<\/?[|｜]{1,2}(?:DSML[|｜]{0,2}[ \t]*[a-z_]*|DSM|DS|D)?$/;
const providerLead =
  /^(?:[ \t\r\n]*<[|｜]{1,2}(?:end▁of▁sentence|Assistant)[|｜]{1,2}>)+/;

function fenceAfter(content: string, fence: string): string {
  const delimiter = /^(`{3,}|~{3,})(.*)$/.exec(content);
  if (!delimiter) return fence;
  const [, marker, tail] = delimiter;
  if (fence)
    return marker[0] === fence[0] &&
      marker.length >= fence.length &&
      !tail.trim()
      ? ""
      : fence;
  return marker[0] === "~" || !tail.includes("`") ? marker : "";
}

function withoutToolMarkup(text: string, inProgress: boolean) {
  if (!/<\/?[|｜]/.test(text)) return { text, discarded: false };
  let fence = "";
  let offset = 0;
  let boundary = -1;
  let incompleteStart = text.length;
  let discarded = false;
  for (const line of text.split("\n")) {
    const start = offset;
    offset += line.length + 1;
    const content = line.replace(/\r$/, "").replace(/^ {0,3}/, "");
    const nextFence = fenceAfter(content, fence);
    if (fence || nextFence) {
      fence = nextFence;
      continue;
    }
    if (/^(?: {4}|\t| {0,3}>)/.test(line)) continue;
    // Preserve examples written as inline code without shifting tag offsets.
    const prose = line.replace(/(`+)(?!`)[^\n]*?\1(?!`)/g, (code) =>
      " ".repeat(code.length),
    );
    for (const tag of prose.matchAll(toolTag)) {
      discarded = true;
      boundary =
        tag[1] && tag[2].endsWith("calls") && tag[0].endsWith(">")
          ? start + tag.index + tag[0].length
          : -1;
    }
    if (offset <= text.length) continue;
    const partial = partialToolTag.exec(prose);
    if (partial?.[0].includes("DSML")) {
      discarded = true;
      boundary = -1;
    } else if (inProgress && partial) {
      incompleteStart = start + partial.index;
    }
  }
  if (!discarded) return { text: text.slice(0, incompleteStart), discarded };
  // In a malformed reply the prose before a closing tag may be an unfinished
  // thought or tool argument. Only a reply after the outer boundary is usable.
  const suffix = boundary < 0 ? "" : text.slice(boundary, incompleteStart);
  return { text: afterEnvelope(suffix.replace(providerLead, "")), discarded };
}

function withoutBrowserControls(reply: string, inProgress: boolean): string {
  if (!reply.includes("::") && !(inProgress && reply.endsWith(":")))
    return reply;
  const lines = reply.split("\n");
  let fence = "";
  const visible = lines.filter((line, index) => {
    const content = line.replace(/\r$/, "").replace(/^ {0,3}/, "");
    const nextFence = fenceAfter(content, fence);
    if (fence || nextFence) {
      fence = nextFence;
      return true;
    }
    if (browserCompletion.test(content)) return false;
    return !(
      inProgress &&
      index === lines.length - 1 &&
      content.length > 0 &&
      (browserCompletionPrefix.startsWith(content) ||
        (content.startsWith(browserCompletionPrefix) &&
          unfinishedTitle.test(content.slice(browserCompletionPrefix.length))))
    );
  });
  if (visible.length === lines.length) return reply;
  const output = visible.join("\n");
  return output.trim() ? output : "";
}

export const missingPublicReply = "本机 AI 工具结束了本轮，未返回可用答复。";
export const missingReplacementReply =
  "新的工具会话仍未返回可用答复。可补充下一步要求，或切换工具接续。";

/** Return the public reply and whether its only content was internal. */
export function inspectPublicReply(text: string, inProgress = false) {
  const provider = withoutToolMarkup(
    withoutLeadingEnvelope(text, inProgress),
    inProgress,
  );
  const answer = unwrapAnswer(
    provider.discarded
      ? withoutLeadingEnvelope(provider.text, inProgress)
      : provider.text,
    inProgress,
  );
  const reply = withoutBrowserControls(answer.text, inProgress);
  return {
    text: reply,
    internalOnly:
      !reply.trim() &&
      (answer.unfinished ||
        provider.discarded ||
        !!openingEnvelope(text.trimStart())),
  };
}

export function publicReplyText(text: string, inProgress = false): string {
  return inspectPublicReply(text, inProgress).text;
}

/** Keep protocol envelopes out of public deltas even when tags span chunks. */
export class PublicReplyStream {
  private pending = "";
  private state: "leading" | "internal" | "answer" | "reply" = "leading";
  private closingMarker = "";
  private removedEnvelope = false;

  write(chunk: string): string {
    if (this.state === "reply") return chunk;
    this.pending += chunk;
    if (this.state === "answer") return "";
    for (;;) {
      if (this.state === "internal") {
        const end = this.pending.indexOf(this.closingMarker);
        if (end === -1) {
          // Keep only enough text to recognize a closing marker split across updates.
          this.pending = this.pending.slice(-(this.closingMarker.length - 1));
          return "";
        }
        this.pending = this.pending.slice(end + this.closingMarker.length);
        this.state = "leading";
        this.removedEnvelope = true;
      }
      const leading = this.pending.trimStart();
      const opener = openingEnvelope(leading, true);
      if (opener === "pending") return "";
      if (opener) {
        this.pending = leading.slice(opener.length);
        this.closingMarker = opener.close;
        this.state = "internal";
        continue;
      }
      if (leading.startsWith(answerOpen)) {
        this.state = "answer";
        return "";
      }
      if (answerOpen.startsWith(leading)) return "";
      this.state = "reply";
      return this.drain();
    }
  }

  endMessage(turnEnded = false): string {
    if (this.state === "answer") {
      this.state = "leading";
      return publicReplyText(this.drain());
    }
    // Tool updates may arrive while either delimiter is still fragmented.
    if (this.state === "internal") {
      if (turnEnded) {
        this.pending = "";
        this.state = "leading";
        this.removedEnvelope = false;
      }
      return "";
    }
    if (!turnEnded && this.state === "leading" && this.pending.trimStart())
      return "";
    const leading = this.state === "leading";
    this.state = "leading";
    return publicReplyText(this.drain(), leading);
  }

  private drain(): string {
    const reply = this.removedEnvelope
      ? afterEnvelope(this.pending)
      : this.pending;
    this.pending = "";
    this.removedEnvelope = false;
    return reply;
  }
}
