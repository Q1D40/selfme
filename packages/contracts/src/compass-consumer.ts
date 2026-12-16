import type { CommandResult, RendererCommand, Reply } from "./contracts.ts";
import {
  COMPASS_QUOTES,
  type CompassQuote,
  type CompassState,
} from "./compass-fallback.ts";
import {
  generatedCompassQuoteSchema,
  type CompassDisplayQuote,
} from "./compass.ts";
import type { AppLocale } from "./language.ts";

/** The titlebar waits only briefly for local IPC, never for generation. Late results cannot replace the open sentence. */
export async function claimCompassQuote({
  locale,
  send,
  fallback,
  legacy,
  timeoutMs = 300,
}: {
  locale: AppLocale;
  send(command: RendererCommand): Promise<Reply<CommandResult>>;
  fallback(): Promise<CompassQuote>;
  legacy?: CompassState | null;
  timeoutMs?: number;
}): Promise<CompassDisplayQuote> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([
      send({
        type: "compass.claim",
        locale,
        commandId: crypto.randomUUID(),
        ...(legacy
          ? {
              legacy: {
                remainingIds: legacy.remaining.map((q) => q.id),
                lastId: legacy.lastId,
                cycle: legacy.cycle,
              },
            }
          : {}),
      }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
    if (response?.ok && response.value.compassQuote) {
      const quote = response.value.compassQuote;
      if (quote.source === "generated") {
        const parsed = generatedCompassQuoteSchema.safeParse(quote);
        if (parsed.success && parsed.data.language === locale)
          return parsed.data;
      } else {
        const known = COMPASS_QUOTES.find(
          (q) => q.id === quote.id && q.text === quote.text,
        );
        if (known) return { ...known };
      }
    }
  } catch {
    /* A local core/IPC failure must not interrupt the ordinary titlebar interaction. */
  } finally {
    if (timer) clearTimeout(timer);
  }
  return fallback();
}
