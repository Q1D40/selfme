import { localizedReleaseNotes } from "./desktop-release.ts";

// Use the same bilingual release in both places. The intro is the short
// summary on the settings card. GitHub keeps the complete installation guide.
export function updateCopy(
  notes: string,
  locale: "en" | "zh-CN",
  platform: string,
) {
  const raw = localizedReleaseNotes(notes, locale).replace(/\r\n?/g, "\n");
  // Older releases used a bullet with a bold label for each section.
  const sections = raw
    .replace(/^- \*\*([^\n*]{1,60})\*\*[ \t　]+(.+)$/gm, "### $1\n\n$2\n")
    .split(
      /^<!-- selfme-details -->[ \t]*$|^### (?:从 \d+\.\d+\.\d+ 升级|Upgrading from \d+\.\d+\.\d+|Upgrade from \d+\.\d+\.\d+)\s*$/im,
    )[0];
  const filtered = sections
    .split(/(?=^### )/m)
    .filter((block) =>
      platform === "darwin"
        ? !/^### Windows(?:[ \t].*)?$/im.test(block)
        : platform === "win32"
          ? !/^### macOS(?:[ \t].*)?$/im.test(block)
          : true,
    )
    .join("")
    .trim();
  const first = filtered.split("\n")[0]?.trim() ?? "";
  const lead = /^(?:#{1,6}\s|[-*+>]\s|\d+[.)]\s)/.test(first) ? "" : first;
  const summary = (
    locale === "zh-CN"
      ? lead.replace(/^SelfMe\s+\d+\.\d+\.\d+[ \t]*[:：·-]?[ \t]*/i, "")
      : lead
  )
    .replace(/\*\*/g, "")
    .trim();
  const rest = filtered.slice(lead.length).trim();
  return {
    summary: summary.length > 150 ? summary.slice(0, 149) + "…" : summary,
    body: lead && /^(?:###\s|[-*+]\s|\d+[.)]\s)/.test(rest) ? rest : filtered,
  };
}
