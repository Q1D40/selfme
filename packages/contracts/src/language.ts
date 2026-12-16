/** Shared language contract; safe in a sandboxed preload (no Node or schema imports). */
export type AppLanguage = "system" | "zh-CN" | "en";
export type AppLocale = "zh-CN" | "en";
export interface LanguagePreference {
  revision: number;
  language: AppLanguage;
  locale: AppLocale;
}
export function isAppLanguage(value: unknown): value is AppLanguage {
  return value === "system" || value === "zh-CN" || value === "en";
}
export function resolveAppLocale(
  language: AppLanguage,
  systemLanguages: readonly string[] = [],
): AppLocale {
  if (language !== "system") return language;
  for (const value of systemLanguages) {
    if (/^zh(?:[-_]|$)/i.test(value)) return "zh-CN";
    if (/^en(?:[-_]|$)/i.test(value)) return "en";
  }
  return "en";
}
