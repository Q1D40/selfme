import { z } from "zod";
import type { CompassQuote } from "./compass-fallback.ts";
import type { AppLocale } from "./language.ts";
import type { AgentToolId } from "./ui-services.ts";

export const compassDirections = [
  "encouragement",
  "judgment",
  "focus",
  "verification",
] as const;
export const compassQuoteSchema = z
  .object({
    text: z.string().trim().min(4).max(160),
    direction: z.enum(compassDirections),
  })
  .strict();
export const generatedCompassQuoteSchema = compassQuoteSchema
  .extend({
    id: z.string().uuid(),
    language: z.enum(["zh-CN", "en"]),
    batchId: z.string().uuid(),
    source: z.literal("generated"),
  })
  .strict();
export type GeneratedCompassQuote = z.infer<typeof generatedCompassQuoteSchema>;
export type CompassDisplayQuote = CompassQuote | GeneratedCompassQuote;
export const compassClaimCommand = z
  .object({
    type: z.literal("compass.claim"),
    locale: z.enum(["zh-CN", "en"]),
    commandId: z.string().uuid(),
    legacy: z
      .object({
        remainingIds: z.array(z.string().max(80)).max(64),
        lastId: z.string().max(80).nullable(),
        cycle: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      })
      .strict()
      .optional(),
  })
  .strict();
export type CompassClaimCommand = z.infer<typeof compassClaimCommand>;
export interface CompassJob {
  id: string;
  attempt: number;
  locale: AppLocale;
  toolId: AgentToolId;
  count: number;
  demand: number;
  status: "running" | "waiting";
  threadId: string | null;
  turnId: string | null;
  startedAt: string;
}

/** Public model output only. Partial useful batches are kept; historical text is not a deduplication input. */
export function parseCompassBatch(
  text: string,
  locale: AppLocale,
  maximum: number,
) {
  if (text.length > 40_000) throw Error("Compass batch is too large.");
  const value = JSON.parse(
    text.trim().replace(/^```(?:json)?\s*\n([\s\S]*)\n```$/i, "$1"),
  );
  const batch = z
    .object({
      language: z.literal(locale),
      quotes: z.array(z.unknown()).min(1).max(64),
    })
    .strict()
    .parse(value);
  const quotes = batch.quotes
    .flatMap((raw) => {
      const result = compassQuoteSchema.safeParse(raw);
      if (!result.success) return [];
      const quote = result.data,
        letters = quote.text.match(/\p{L}/gu) ?? [],
        han = quote.text.match(/\p{Script=Han}/gu) ?? [];
      if (
        /[\r\n\u0000-\u001f\u007f<>]|https?:\/\//i.test(quote.text) ||
        !letters.length
      )
        return [];
      if (
        locale === "zh-CN"
          ? quote.text.length > 60 ||
            han.length < 4 ||
            han.length / letters.length < 0.4
          : han.length > 0 ||
            !/[a-z]/i.test(quote.text) ||
            quote.text.split(/\s+/).length < 3
      )
        return [];
      return [quote];
    })
    .slice(0, maximum);
  if (!quotes.length) throw Error("No usable compass lines were returned.");
  return quotes;
}
