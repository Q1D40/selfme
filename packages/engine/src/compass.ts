import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  COMPASS_QUOTES,
  consumeCompass,
  initialCompassState,
  readCompassState,
  type CompassState,
} from "../../contracts/src/compass-fallback.ts";
import {
  generatedCompassQuoteSchema,
  parseCompassBatch,
  type CompassClaimCommand,
  type CompassDisplayQuote,
  type CompassJob,
  type GeneratedCompassQuote,
} from "../../contracts/src/compass.ts";
import type { AppLocale } from "../../contracts/src/language.ts";
import type { AgentToolId } from "../../contracts/src/ui-services.ts";
import type { Store } from "./store.ts";

const key = "compass.reserves.v1";
interface Pool {
  remaining: GeneratedCompassQuote[];
  fallback: CompassState | null;
  demand: number;
  handled: number;
  usedAt: number;
  attemptedAt: number;
  failures: number;
}
interface Saved {
  schema: 1;
  pools: Record<AppLocale, Pool>;
  job: CompassJob | null;
  claims: Array<{ id: string; hash: string; quote: CompassDisplayQuote }>;
}
interface Actions {
  busy(): boolean;
  tool(): AgentToolId | null;
  launch(job: CompassJob): Promise<void>;
  interrupt(job: CompassJob): Promise<void>;
}
export interface CompassPolicy {
  idleMs: number;
  cooldownMs: number;
  capacity: number;
  lowWater: number;
  batchSize: number;
}
const emptyPool = (): Pool => ({
  remaining: [],
  fallback: null,
  demand: 0,
  handled: 0,
  usedAt: 0,
  attemptedAt: 0,
  failures: 0,
});
const positive = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const poolSchema = z
  .object({
    remaining: z.array(generatedCompassQuoteSchema).max(128),
    fallback: z.unknown(),
    demand: positive,
    handled: positive,
    usedAt: positive,
    attemptedAt: positive,
    failures: positive,
  })
  .strict();
const jobSchema = z
  .object({
    id: z.string().uuid(),
    attempt: z.number().int().min(1).max(3),
    locale: z.enum(["zh-CN", "en"]),
    toolId: z.enum([
      "codex",
      "claude",
      "antigravity",
      "grok",
      "qwen",
      "kimi",
      "minimax",
      "dsh",
    ]),
    count: z.number().int().min(1).max(64),
    demand: positive,
    status: z.enum(["running", "waiting"]),
    threadId: z.string().nullable(),
    turnId: z.string().nullable(),
    startedAt: z.string(),
  })
  .strict();
const savedSchema = z
  .object({
    schema: z.literal(1),
    pools: z.object({ "zh-CN": poolSchema, en: poolSchema }).strict(),
    job: jobSchema.nullable(),
    claims: z
      .array(
        z
          .object({
            id: z.string().uuid(),
            hash: z.string(),
            quote: z.unknown(),
          })
          .strict(),
      )
      .max(64),
  })
  .strict();

/** Application-level reserves. No project input, user conversation, calendar refill or history deduplication. */
export class CompassService {
  readonly policy: CompassPolicy;
  private idleAt: number;
  private state: Saved;
  constructor(
    private store: Store,
    private actions: Actions,
    policy: Partial<CompassPolicy> = {},
    private clock = Date.now,
    private random = Math.random,
  ) {
    this.policy = {
      idleMs: 180000,
      cooldownMs: 300000,
      capacity: 48,
      lowWater: 8,
      batchSize: 16,
      ...policy,
    };
    if (
      Object.values(this.policy).some(
        (v) => !Number.isSafeInteger(v) || v < 0,
      ) ||
      this.policy.capacity > 128 ||
      !this.policy.capacity ||
      this.policy.batchSize < 1 ||
      this.policy.batchSize > 64 ||
      this.policy.lowWater < 1 ||
      this.policy.lowWater > this.policy.capacity
    )
      throw Error("Invalid compass reserve policy.");
    this.idleAt = clock();
    this.state = this.restore();
    if (this.state.job) {
      const job = this.state.job;
      this.state.pools[job.locale].handled = Math.max(
        this.state.pools[job.locale].handled,
        job.demand,
      );
      this.state.job = null;
      this.checkpoint("compass.batch.interrupted", {
        id: job.id,
        reason: "restart",
      });
    }
  }
  private restore(): Saved {
    const parsed = savedSchema.safeParse(this.store.preference(key));
    if (!parsed.success)
      return {
        schema: 1,
        pools: { "zh-CN": emptyPool(), en: emptyPool() },
        job: null,
        claims: [],
      };
    const raw = parsed.data;
    const display = (value: unknown): CompassDisplayQuote | null => {
      const generated = generatedCompassQuoteSchema.safeParse(value);
      if (generated.success) return generated.data;
      return (
        COMPASS_QUOTES.find(
          (q) => JSON.stringify(q) === JSON.stringify(value),
        ) ?? null
      );
    };
    return {
      schema: 1,
      pools: Object.fromEntries(
        (["zh-CN", "en"] as const).map((locale) => [
          locale,
          {
            ...raw.pools[locale],
            remaining: raw.pools[locale].remaining
              .filter((q) => q.language === locale)
              .slice(0, this.policy.capacity),
            fallback: readCompassState(
              JSON.stringify(raw.pools[locale].fallback),
            ),
          },
        ]),
      ) as Saved["pools"],
      job: raw.job,
      claims: raw.claims.flatMap((c) => {
        const quote = display(c.quote);
        return quote ? [{ ...c, quote }] : [];
      }),
    };
  }
  private save() {
    this.store.putPreference(key, this.state);
  }
  private checkpoint(kind?: string, data: Record<string, unknown> = {}) {
    try {
      this.save();
      if (kind) this.store.event(null, kind, data);
    } catch {
      /* Auxiliary lifecycle failures never block foreground work or shutdown. */
    }
  }
  current() {
    return this.state.job ? structuredClone(this.state.job) : null;
  }
  isRunning() {
    return this.state.job?.status === "running";
  }
  inspect(locale: AppLocale) {
    const p = this.state.pools[locale];
    return {
      remaining: p.remaining.length,
      demand: p.demand,
      handled: p.handled,
      failures: p.failures,
      job: this.current(),
    };
  }
  claim(command: CompassClaimCommand): CompassDisplayQuote | null {
    const hash = createHash("sha256")
        .update(JSON.stringify(command))
        .digest("hex"),
      receipt = this.store.receipt(command.commandId);
    if (receipt) {
      if (receipt.hash !== hash || receipt.kind !== command.type)
        throw Error("这条操作标识已用于其他请求。");
      return structuredClone(
        this.state.claims.find((c) => c.id === command.commandId)?.quote ??
          null,
      );
    }
    const before = structuredClone(this.state);
    try {
      return this.store.transaction(() => {
        const p = this.state.pools[command.locale];
        let quote: CompassDisplayQuote;
        if (p.remaining.length) {
          const index = Math.min(
            p.remaining.length - 1,
            Math.max(0, Math.floor(this.random() * p.remaining.length)),
          );
          quote = p.remaining.splice(Number.isFinite(index) ? index : 0, 1)[0];
        } else {
          if (!p.fallback && command.legacy) {
            const { remainingIds, lastId, cycle } = command.legacy;
            const remaining = remainingIds.map((id) =>
              COMPASS_QUOTES.find((q) => q.id === id),
            );
            if (remaining.every((q) => !!q))
              p.fallback = readCompassState(
                JSON.stringify({
                  schema: 1,
                  language: "zh-CN",
                  remaining,
                  lastId,
                  cycle,
                  used: lastId !== null,
                }),
              );
          }
          const next = consumeCompass(
            p.fallback ?? initialCompassState(this.random),
            this.random,
          );
          p.fallback = next.state;
          quote = next.quote;
        }
        p.demand++;
        p.usedAt = this.clock();
        this.state.claims.push({ id: command.commandId, hash, quote });
        this.state.claims = this.state.claims.slice(-64);
        this.save();
        this.store.putReceipt(
          command.commandId,
          command.type,
          command.commandId,
          hash,
        );
        return structuredClone(quote);
      });
    } catch (error) {
      this.state = before;
      throw error;
    }
  }
  foreground() {
    this.idleAt = this.clock();
    const job = this.state.job;
    if (job?.status !== "running") return;
    const previous = structuredClone(job);
    job.status = "waiting";
    job.threadId = null;
    job.turnId = null;
    this.checkpoint();
    void this.actions.interrupt(previous).catch(() => {});
  }
  async tick() {
    if (
      this.actions.busy() ||
      this.clock() - this.idleAt < this.policy.idleMs ||
      this.state.job?.status === "running"
    )
      return;
    const tool = this.actions.tool();
    if (!tool) return;
    const pending = this.state.job;
    const eligible = (["zh-CN", "en"] as const)
      .filter((locale) => {
        const p = this.state.pools[locale],
          backoff = Math.min(
            3600000,
            this.policy.cooldownMs * 2 ** Math.min(4, p.failures),
          );
        return (
          p.demand > p.handled &&
          p.remaining.length < this.policy.lowWater &&
          (!p.attemptedAt || this.clock() - p.attemptedAt >= backoff)
        );
      })
      .sort((a, b) => this.state.pools[b].usedAt - this.state.pools[a].usedAt);
    const locale = pending?.locale ?? eligible[0];
    if (!locale) return;
    const p = this.state.pools[locale],
      room = this.policy.capacity - p.remaining.length;
    if (room <= 0) {
      if (pending) this.settle(pending, "already-full");
      return;
    }
    const job: CompassJob = {
      id: pending?.id ?? randomUUID(),
      attempt: (pending?.attempt ?? 0) + 1,
      locale,
      toolId: tool,
      count: Math.min(this.policy.batchSize, 64, room),
      demand: p.demand,
      status: "running",
      threadId: null,
      turnId: null,
      startedAt: pending?.startedAt ?? new Date(this.clock()).toISOString(),
    };
    if (job.attempt > 3) {
      this.settle(job, "foreground-interruptions");
      return;
    }
    const before = structuredClone(this.state);
    try {
      this.store.transaction(() => {
        this.state.job = job;
        p.attemptedAt = this.clock();
        this.save();
        this.store.event(null, "compass.batch.started", {
          id: job.id,
          attempt: job.attempt,
          locale,
          toolId: tool,
          count: job.count,
        });
      });
    } catch (error) {
      this.state = before;
      throw error;
    }
    try {
      await this.actions.launch(structuredClone(job));
    } catch (error) {
      this.fail(
        job,
        error instanceof Error ? error.message : "generation-failed",
      );
    }
  }
  matches(job: CompassJob) {
    const current = this.state.job;
    return (
      !!current &&
      current.id === job.id &&
      current.attempt === job.attempt &&
      current.status === "running"
    );
  }
  attach(job: CompassJob, threadId: string, turnId?: string) {
    if (!this.matches(job)) return false;
    this.state.job!.threadId = threadId;
    if (turnId) this.state.job!.turnId = turnId;
    this.checkpoint();
    return true;
  }
  complete(
    job: CompassJob,
    turnId: string,
    text: string,
    model?: string | null,
  ) {
    if (
      !this.matches(job) ||
      (this.state.job?.turnId && this.state.job.turnId !== turnId)
    )
      return;
    if (this.actions.busy()) {
      this.foreground();
      return;
    }
    const values = parseCompassBatch(text, job.locale, job.count),
      before = structuredClone(this.state);
    try {
      this.store.transaction(() => {
        const p = this.state.pools[job.locale],
          count = Math.min(
            values.length,
            this.policy.capacity - p.remaining.length,
          );
        p.remaining.push(
          ...values.slice(0, count).map((q) => ({
            ...q,
            id: randomUUID(),
            language: job.locale,
            batchId: job.id,
            source: "generated" as const,
          })),
        );
        p.handled = Math.max(p.handled, job.demand);
        p.failures = 0;
        this.state.job = null;
        this.save();
        this.store.event(null, "compass.batch.completed", {
          id: job.id,
          attempt: job.attempt,
          locale: job.locale,
          toolId: job.toolId,
          model: model ?? null,
          count,
          rejected: Math.max(0, job.count - count),
        });
      });
    } catch (error) {
      this.state = before;
      throw error;
    }
  }
  private settle(job: CompassJob, reason: string) {
    const p = this.state.pools[job.locale];
    p.handled = Math.max(p.handled, job.demand);
    p.failures = Math.min(100, p.failures + 1);
    this.state.job = null;
    this.checkpoint("compass.batch.deferred", {
      id: job.id,
      attempt: job.attempt,
      locale: job.locale,
      toolId: job.toolId,
      reason,
    });
  }
  fail(job: CompassJob, reason: string) {
    if (this.matches(job)) this.settle(job, reason);
  }
  shutdown() {
    const job = this.state.job;
    if (job) this.settle(job, "shutdown");
  }
}
