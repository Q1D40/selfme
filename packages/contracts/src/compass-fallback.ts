/** Bundled fallback only. This module does not ask a CLI to generate text. */
export type CompassDirection =
  "encouragement" | "judgment" | "focus" | "verification";
export interface CompassQuote {
  id: string;
  text: string;
  direction: CompassDirection;
  language: "zh-CN";
  batchId: "bundled-zh-CN-v1";
  source: "bundled";
}
export interface CompassState {
  schema: 1;
  language: "zh-CN";
  /** Membership is the pending-display state; consumed entries leave this queue. */
  remaining: CompassQuote[];
  lastId: string | null;
  cycle: number;
  used: boolean;
}
export const COMPASS_STORAGE_KEY = "selfme-app-compass-v1";
const lines = [
  "今天只推进一个关键点，也算向前。",
  "不必一次想清全部，先确认下一步。",
  "把模糊的想法说出来，下一步会更清楚。",
  "允许第一步小一点，让真实反馈带路。",
  "暂时没有答案，也可以先缩小问题。",
  "能少一点反复，就是值得做的改进。",
  "先让一个真实场景顺畅起来。",
  "让下一步更明确，本身就是进展。",
  "复杂的问题，可以从一个具体例子开始。",
  "先把重要的事情推进一点，再追求完整。",
  "保留有用的发现，今天的探索就有了去处。",
  "想清楚一处边界，也是在推进工作。",
  "慢一点确认方向，后面可能走得更稳。",
  "先完成一个小闭环，再决定走多远。",
  "不确定时，先做能带来信息的那一步。",
  "留一点空白，给后续发现留出位置。",
  "现在最需要确认的，是做法，还是目标？",
  "这次改进，最希望替谁省下什么？",
  "哪个问题解决后，其他事情会更容易？",
  "下一步做什么，能最快减少不确定性？",
  "先弄清问题，再决定需要多少功能。",
  "这项判断，有哪些依据还需要补齐？",
  "如果只保留一项改动，你会选哪一项？",
  "真正卡住进展的，是信息、决定，还是行动？",
  "这处复杂度，换来了什么具体好处？",
  "可以交给 AI 的探索，是否还在等你逐步安排？",
  "有没有更小的改动，能得到同样的结果？",
  "现在该继续探索，还是先验证已有想法？",
  "从使用者的角度，这一步意味着什么？",
  "看见一个具体场景，再决定要不要抽象。",
  "这个决定，会让下一次工作更省心吗？",
  "把必须决定的事，与可以继续探索的事分开。",
  "这一步，仍然服务于最初想解决的问题吗？",
  "先解决当前问题，再判断是否值得扩展。",
  "新想法可以记下，当前目标也值得守住。",
  "为了完整而增加的内容，真的会被用到吗？",
  "别让组织工作的成本，超过工作本身。",
  "能表达清楚的关系，不必再增加一个概念。",
  "这次扩展，是实际需要，还是对遗漏的担心？",
  "回到最初的问题，看看它是否仍未解决。",
  "暂时用不到的能力，可以晚一点决定。",
  "留有扩展空间，也可以先保持简单。",
  "目标变了，就先把新的约定说清楚。",
  "把重要的边界说明白，给探索留下自由。",
  "当前这一步，有没有悄悄扩大工作范围？",
  "这处设计，是让人更轻松，还是多了一件事？",
  "先问为什么需要，再问怎样做得更多。",
  "保持方向，也允许做法随着证据变化。",
  "看起来完成了，和已经验证过了，还有多远？",
  "这项结论，来自观察、推理，还是尚待确认？",
  "顺畅的正常流程之外，失败后还能继续吗？",
  "先约定怎样算完成，再判断是否已经完成。",
  "有没有一个例子，能检验当前的假设？",
  "结果值得保留，得到结果的依据也一样。",
  "把未确认的部分留出来，判断会更可靠。",
  "下一位接手的人，能理解这次决定的原因吗？",
  "改动之后，原本好用的部分还好用吗？",
  "这次检查，覆盖了真正重要的风险吗？",
  "AI 给出了结论，支持它的依据在哪里？",
  "一次成功之后，还需要核对哪些条件？",
  "当输入和预期不同，结果会怎样？",
  "哪些内容可以确认，哪些仍需要保留疑问？",
  "一个可重复的检查，比一句完成更有说服力。",
  "把这次学到的东西，留给下一轮工作。",
] as const;
const directions: CompassDirection[] = [
  "encouragement",
  "judgment",
  "focus",
  "verification",
];
export const COMPASS_QUOTES: readonly Readonly<CompassQuote>[] = Object.freeze(
  lines.map((text, index) =>
    Object.freeze({
      id: `bundled-zh-CN-v1-${index + 1}`,
      text,
      direction: directions[Math.floor(index / 16)],
      language: "zh-CN" as const,
      batchId: "bundled-zh-CN-v1" as const,
      source: "bundled" as const,
    }),
  ),
);
const byId = new Map(COMPASS_QUOTES.map((quote) => [quote.id, quote]));

function shuffled(random: () => number, lastId: string | null): CompassQuote[] {
  const remaining = COMPASS_QUOTES.map((quote) => ({ ...quote }));
  for (let i = remaining.length - 1; i > 0; i--) {
    const value = random();
    const j = Number.isFinite(value)
      ? Math.min(i, Math.max(0, Math.floor(value * (i + 1))))
      : 0;
    [remaining[i], remaining[j]] = [remaining[j], remaining[i]];
  }
  if (remaining.at(-1)?.id === lastId)
    [remaining[0], remaining[remaining.length - 1]] = [
      remaining[remaining.length - 1],
      remaining[0],
    ];
  return remaining;
}
export function initialCompassState(random = Math.random): CompassState {
  return {
    schema: 1,
    language: "zh-CN",
    remaining: shuffled(random, null),
    lastId: null,
    cycle: 1,
    used: false,
  };
}
/** Invalid storage recovers locally; it never displays injected or malformed text. */
export function readCompassState(
  serialized: string | null,
): CompassState | null {
  if (!serialized || serialized.length > 64_000) return null;
  try {
    const data: unknown = JSON.parse(serialized);
    if (!data || typeof data !== "object") return null;
    const value = data as Partial<CompassState>;
    if (
      value.schema !== 1 ||
      value.language !== "zh-CN" ||
      !Array.isArray(value.remaining) ||
      value.remaining.length > COMPASS_QUOTES.length ||
      !Number.isSafeInteger(value.cycle) ||
      value.cycle! < 1 ||
      typeof value.used !== "boolean" ||
      (value.lastId !== null &&
        (typeof value.lastId !== "string" || !byId.has(value.lastId)))
    )
      return null;
    const seen = new Set<string>();
    const remaining: CompassQuote[] = [];
    for (const entry of value.remaining) {
      if (!entry || typeof entry !== "object") return null;
      const known = byId.get(entry.id);
      if (
        !known ||
        seen.has(entry.id) ||
        Object.entries(known).some(
          ([key, expected]) => entry[key as keyof CompassQuote] !== expected,
        )
      )
        return null;
      seen.add(entry.id);
      remaining.push({ ...known });
    }
    if (
      value.used !== (value.lastId !== null) ||
      (value.lastId !== null && seen.has(value.lastId))
    )
      return null;
    return {
      schema: 1,
      language: "zh-CN",
      remaining,
      lastId: value.lastId!,
      cycle: value.cycle!,
      used: value.used,
    };
  } catch {
    return null;
  }
}
export function consumeCompass(
  state: CompassState,
  random = Math.random,
): { quote: CompassQuote; state: CompassState } {
  const exhausted = !state.remaining.length;
  const remaining = exhausted
    ? shuffled(random, state.lastId)
    : state.remaining.slice();
  const quote = { ...remaining.pop()! };
  return {
    quote,
    state: {
      schema: 1,
      language: "zh-CN",
      remaining,
      lastId: quote.id,
      cycle: exhausted
        ? state.cycle < Number.MAX_SAFE_INTEGER
          ? state.cycle + 1
          : 1
        : state.cycle,
      used: true,
    },
  };
}
export interface CompassStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
export interface CompassLocks {
  request<T>(name: string, callback: () => T | Promise<T>): Promise<T>;
}

/** A claim performs a fresh read inside the origin-wide lock, then persists consumption. */
export function createCompassRepository({
  storage,
  locks,
  random = Math.random,
}: {
  storage?: CompassStorage;
  locks?: CompassLocks;
  random?: () => number;
} = {}) {
  let memory: CompassState | null = null;
  let unsaved = false;
  let tail = Promise.resolve();
  const consume = () => {
    let latest: CompassState | null = null;
    try {
      latest =
        storage && !unsaved
          ? readCompassState(storage.getItem(COMPASS_STORAGE_KEY))
          : null;
    } catch {
      /* Keep the in-memory queue when persistent storage is unavailable. */
    }
    const result = consumeCompass(
      latest ?? memory ?? initialCompassState(random),
      random,
    );
    memory = result.state;
    unsaved = true;
    try {
      if (storage) {
        storage.setItem(COMPASS_STORAGE_KEY, JSON.stringify(result.state));
        unsaved = false;
      }
    } catch {
      /* A storage failure must not interrupt the user's project work. */
    }
    return result.quote;
  };
  return {
    claim(): Promise<CompassQuote> {
      const operation = tail.then(async () => {
        if (!locks) return consume();
        let acquired = false;
        try {
          return await locks.request(COMPASS_STORAGE_KEY, () => {
            acquired = true;
            return consume();
          });
        } catch (error) {
          if (acquired) throw error;
          return consume();
        }
      });
      tail = operation.then(
        () => {},
        () => {},
      );
      return operation;
    },
  };
}
