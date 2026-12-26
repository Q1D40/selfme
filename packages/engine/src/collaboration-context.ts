import type {
  AgentMessage,
  HarnessAgent,
} from "../../contracts/src/collaboration.ts";

// The graph is a routing directory. Knowing a task ID does not grant access to
// its assignment, its original materials or the worker's private work log.
export function ownsAssignment(actor: HarnessAgent, task: HarnessAgent) {
  return (
    actor.rootRunId === task.rootRunId &&
    (!actor.parentId || actor.id === task.id || task.parentId === actor.id)
  );
}

export function readsResult(actor: HarnessAgent, task: HarnessAgent) {
  return (
    ownsAssignment(actor, task) ||
    (actor.rootRunId === task.rootRunId && actor.dependsOn.includes(task.id))
  );
}

export function prefix(text: string, length: number) {
  if (text.length <= length) return text;
  return text.slice(0, length - (isLowSurrogate(text, length) ? 1 : 0));
}
function isLowSurrogate(text: string, index: number) {
  const code = text.charCodeAt(index);
  return code >= 0xdc00 && code <= 0xdfff;
}
export function originalPage(text: string, offset = 0, limit = 6000) {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > text.length ||
    isLowSurrogate(text, offset)
  )
    throw Error("原文位置无效，请使用上次返回的 nextOffset。");
  const body = prefix(text.slice(offset), limit);
  const end = offset + body.length;
  return {
    text: body,
    offset,
    totalLength: text.length,
    nextOffset: end < text.length ? end : null,
  };
}

export function messageStart(
  mailbox: AgentMessage[],
  end: number,
  count: number,
) {
  let first = end;
  let remaining = 19200;
  while (first > 0 && end - first < count) {
    const previous = mailbox[first - 1];
    if (previous.text.length > remaining && first < end) break;
    remaining -= previous.text.length;
    first--;
  }
  return first;
}

// Share a bounded excerpt budget across unique deliveries. Short results give
// their spare space back to the longer ones, independent of insertion order.
function distribute(
  tasks: HarnessAgent[],
  available: number,
  texts: Map<string, string>,
  sizes: Map<string, number>,
) {
  const ranked = tasks
    .slice()
    .sort((a, b) => texts.get(a.id)!.length - texts.get(b.id)!.length);
  for (const [i, task] of ranked.entries()) {
    const n = Math.min(
      texts.get(task.id)!.length,
      1600,
      Math.floor(available / (ranked.length - i)),
    );
    sizes.set(task.id, n);
    available -= n;
  }
  return available;
}

export function resultIndex(
  actor: HarnessAgent,
  all: HarnessAgent[],
  current: (task: HarnessAgent) => boolean,
  fullText: (task: HarnessAgent) => string,
) {
  const consumed = new Set(
    all.flatMap((t) =>
      ["proposed", "stale", "cancelled", "blocked", "failed"].includes(t.status)
        ? []
        : t.dependsOn,
    ),
  );
  const direct = new Set(actor.dependsOn);
  const dependencies = all.filter((t) => direct.has(t.id));
  const eligible = all.filter(
    (t) => t.result && readsResult(actor, t) && current(t),
  );
  const groups = [
    eligible.filter((t) => direct.has(t.id)),
    eligible.filter(
      (t) =>
        !direct.has(t.id) && (t.status !== "completed" || !consumed.has(t.id)),
    ),
    eligible.filter(
      (t) =>
        !direct.has(t.id) && t.status === "completed" && consumed.has(t.id),
    ),
  ];
  const owners = new Map<string, string>();
  const refs = new Map<string, string>();
  const texts = new Map<string, string>();
  const sizes = new Map<string, number>();
  let remaining = 18000;
  for (const group of groups) {
    const unique: HarnessAgent[] = [];
    for (const task of group) {
      const key = task.result!.attemptId;
      if (!owners.has(key)) {
        owners.set(key, task.id);
        texts.set(task.id, fullText(task));
        unique.push(task);
      }
      refs.set(task.id, owners.get(key)!);
    }
    remaining = distribute(unique, remaining, texts, sizes);
  }
  // Preserve useful evidence within the same text budget. Oversubscribed
  // batches retain their evidence count and the lookup key instead.
  const evidenceSlots = eligible.reduce(
    (n, t) =>
      n + (sizes.has(t.id) ? Math.min(2, t.result!.evidence.length) : 0),
    0,
  );
  const quoteLimit = evidenceSlots
    ? Math.min(400, Math.floor(remaining / evidenceSlots))
    : 0;
  const preview = (task: HarnessAgent) => {
    const text = texts.get(task.id),
      n = sizes.get(task.id);
    if (!text || !n || !task.result) return null;
    const { agentId, attemptId, outcome, evidence } = task.result;
    const truncated = n < text.length;
    const start = truncated ? Math.ceil(n * 0.6) : n;
    const tail = text.length - (n - start);
    return {
      agentId,
      attemptId,
      outcome,
      summary: prefix(text, start),
      truncated,
      ...(truncated
        ? {
            tail: text.slice(tail + (isLowSurrogate(text, tail) ? 1 : 0)),
            totalLength: text.length,
          }
        : {}),
      evidenceCount: evidence.length,
      ...(evidence.length && quoteLimit >= 64
        ? {
            evidence: evidence.slice(0, 2).map((source, index) => ({
              ...source,
              index,
              quote: prefix(source.quote, quoteLimit),
              truncated: source.quote.length > quoteLimit,
            })),
          }
        : {}),
    };
  };
  return {
    entry: (t: HarnessAgent) => ({
      ...(t.result && readsResult(actor, t)
        ? {
            resultState: refs.has(t.id) ? "current" : "stale",
            resultRef: refs.get(t.id),
          }
        : {}),
      result: direct.has(t.id) ? null : preview(t),
    }),
    dependencyResults: dependencies.map((t) => ({
      agentId: t.id,
      title: t.title,
      resultRef: refs.get(t.id),
      result: preview(t),
    })),
  };
}
