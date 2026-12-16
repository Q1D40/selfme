import type { AppLocale } from "./language.ts";

// Paths in catalogues, manifests and stored references stay language-neutral.
// Resolve a declared built-in document only after ownership has been checked.
export function builtinDocumentPath(path: string, locale: AppLocale) {
  if (locale !== "en") return path;
  return path.replace(
    /^(resources\/capabilities\/)?(?=(?:skills|templates|plugins)\/.*\.(?:md|csv)$)/,
    "$1en/",
  );
}
