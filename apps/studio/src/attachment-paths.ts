import { LOCAL_ATTACHMENTS_HEADER } from "../../../packages/contracts/src/contracts.ts";

export const workbenchAttachment = (path: string) =>
  path.startsWith("workbench-attachment:");

export function attachmentName(path: string) {
  const name =
    path
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .pop() || path;
  if (workbenchAttachment(path)) {
    try {
      return decodeURIComponent(name);
    } catch {
      /* Keep an older literal name. */
    }
  }
  return name;
}

export function attachmentPathKey(path: string) {
  return /^(?:[A-Za-z]:[\\/]|\\\\)/.test(path)
    ? path
        .replaceAll("/", "\\")
        .replace(/^[a-z]:/, (drive) => drive.toUpperCase())
    : path;
}

export function mergeAttachmentPaths(
  existing: readonly string[],
  incoming: readonly string[],
) {
  const paths = new Map<string, string>();
  for (const value of [...existing, ...incoming]) {
    if (!value) continue;
    const key = attachmentPathKey(value);
    if (!paths.has(key)) paths.set(key, value);
  }
  return [...paths.values()];
}

export function splitComposerAttachments(text: string): {
  text: string;
  paths: string[];
} {
  const full = text.lastIndexOf(LOCAL_ATTACHMENTS_HEADER);
  const header =
    full >= 0 ? LOCAL_ATTACHMENTS_HEADER : LOCAL_ATTACHMENTS_HEADER.trimStart();
  const at = full >= 0 ? full : text.startsWith(header) ? 0 : -1;
  if (at >= 0) {
    const lines = text.slice(at + header.length).split("\n");
    const paths: string[] = [];
    try {
      for (const line of lines) {
        if (!line.startsWith('- "')) return { text, paths: [] };
        const path: unknown = JSON.parse(line.slice(2));
        if (
          typeof path !== "string" ||
          !(
            /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(path) ||
            workbenchAttachment(path)
          )
        )
          return { text, paths: [] };
        paths.push(path);
      }
      return { text: text.slice(0, at), paths };
    } catch {
      /* An ordinary message can also contain the attachment heading. */
    }
  }
  return { text, paths: [] };
}
