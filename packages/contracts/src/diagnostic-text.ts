// A field may contain a quoted JSON or shell value (including escaped quotes).
// If the quote is incomplete, discard the rest of that line rather than a prefix.
const secretValue =
  /(?:"(?:\\[^\r\n]|[^"\\\r\n])*"|'(?:\\[^\r\n]|[^'\\\r\n])*'|["'][^\r\n]*|\[REDACTED\]|[^\s,;}"']+)/
    .source;
const credentialField = new RegExp(
  String.raw`(["']?\b(?:[\w-]{1,96}[_-])?(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|auth[_ -]?token|authorization|password|(?:client[_ -]?)?secret|token|(?:set-)?cookie)["']?[ \t]*[:=][ \t]*)` +
    secretValue,
  "gi",
);
const credentialFlag = new RegExp(
  String.raw`(--(?:api[-_]?key|(?:access[-_]?|refresh[-_]?|auth[-_]?)?token|password|(?:client[-_]?)?secret|cookie)(?:[ \t]+|=[ \t]*))` +
    secretValue,
  "gi",
);

/** Keep error text readable in the activity record without displaying credentials. */
export function diagnosticText(value: string): string {
  return (
    value
      .replace(/\x1b\][^\x07\x1b\r\n]*(?:\x07|\x1b\\)/g, "")
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
      // An HTTP header may have a scheme and multiple space-separated fields.
      // Handle these before key/value pairs so no trailing credential survives.
      .replace(
        /(\b(?:(?:proxy-)?authorization|(?:set-)?cookie)[ \t]*[:=][ \t]*)[^\r\n]+/gi,
        "$1[REDACTED]",
      )
      .replace(/\b(Bearer|Basic)[ \t]+[A-Za-z0-9+/=._~-]+/gi, "$1 [REDACTED]")
      .replace(credentialFlag, "$1[REDACTED]")
      .replace(credentialField, "$1[REDACTED]")
      .replace(
        /\b(?:sk-|AIza|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{8,}/g,
        "[REDACTED]",
      )
      .replace(/https?:\/\/[^\s<>"']+/g, (raw) => {
        try {
          const url = new URL(raw);
          if (!url.username && !url.password && !url.search && !url.hash)
            return raw;
          url.username = "";
          url.password = "";
          if (url.search) url.search = "?[REDACTED]";
          if (url.hash) url.hash = "#[REDACTED]";
          return url.href;
        } catch {
          return "[URL]";
        }
      })
  );
}
