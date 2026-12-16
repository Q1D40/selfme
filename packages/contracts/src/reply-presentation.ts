import type { WorkItem } from "./contracts.ts";

// Some CLIs send public tool-planning notes as normal replies. Only fold these when
// intermediate. Neither locale nor length alone determines which messages to fold.
export function isProcessCommentary(text: string) {
  if (text.length < 360 || /^\s*(?:\x60\x60\x60|~~~|>)/u.test(text))
    return false;
  const sample = text
    .slice(0, 6000)
    .replace(/(?:\x60\x60\x60|~~~)[\s\S]*?(?:\x60\x60\x60|~~~|$)/gu, "");
  const cues = sample.match(
    /\b(?:let me|I (?:need to|should|could|can|will|have to)|I'll|we (?:need to|should))\b|我(?:需要|应该|可以|得|先)|让我|接下来我/giu,
  );
  if (!cues || cues.length < 2) return false;
  return (
    /\b(?:selfme_|mcp__)\w+|sourceVersion|tool[_ ]?(?:call|input|schema)|工具(?:调用|参数)|草稿\s*ID/iu.test(
      sample,
    ) ||
    (sample.length >= 1000 &&
      cues.length >= 4 &&
      /\b(?:tool|schema|arguments|JSON|revision)\b|参数|字段|工具/iu.test(
        sample,
      ))
  );
}

export function processMessages(
  messages: readonly WorkItem[],
  live?: { id: string; turnId?: string | null },
) {
  const seen = new Set<string>();
  const folded = new Set<WorkItem>();
  for (let i = messages.length - 1; i >= 0; i--) {
    const item = messages[i];
    if (item.type !== "agentMessage" || !item.text.trim() || !item.turnId)
      continue;
    const turn = item.runId + "/" + item.turnId;
    if (
      (seen.has(turn) ||
        (live?.id === item.runId && live.turnId === item.turnId)) &&
      isProcessCommentary(item.text)
    )
      folded.add(item);
    seen.add(turn);
  }
  return folded;
}
