import english from "./locales/en.json" with { type: "json" };
import type { AppLocale } from "./language.ts";
const catalog: Readonly<Record<string, string>> = english;
const patterns: Array<{ pattern: RegExp; english: string }> = [];
for (const [source, value] of Object.entries(catalog)) {
  if (!/\{\d+\}/.test(source)) continue;
  const literal = source
    .split(/(\{\d+\})/)
    .map((p) =>
      /^\{\d+\}$/.test(p)
        ? "([\\s\\S]*?)"
        : p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    )
    .join("");
  patterns.push({ pattern: new RegExp("^" + literal + "$"), english: value });
}
/** Only call for application-owned display text. User/native content is never passed here. */
export function translateAppText(source: string, locale: AppLocale): string {
  if (locale !== "en" || !source) return source;
  const found = Object.hasOwn(catalog, source) ? catalog[source] : undefined;
  if (found !== undefined) return found;
  if (!/[\u3400-\u9fff]/.test(source)) return source;
  for (const p of patterns) {
    const match = p.pattern.exec(source);
    if (match)
      return p.english.replace(
        /\{(\d+)\}/g,
        (_, n) => match[Number(n) + 1] ?? "",
      );
  }
  return source;
}
export function formatAppText(
  source: string,
  values: readonly unknown[],
  locale: AppLocale,
): string {
  const target =
    locale === "en"
      ? Object.hasOwn(catalog, source)
        ? catalog[source]
        : source
      : source;
  return target.replace(/\{(\d+)\}/g, (_, n) =>
    String(values[Number(n)] ?? ""),
  );
}
export function formatAppDate(
  date: string | number | Date,
  locale: AppLocale,
  options: Intl.DateTimeFormatOptions = {},
): string {
  const value = new Date(date);
  return Number.isFinite(value.getTime())
    ? new Intl.DateTimeFormat(locale, options).format(value)
    : "";
}
