import type { RunView } from "../../../packages/contracts/src/contracts.ts";
import { resolveBundledSample } from "../../../packages/contracts/src/professional-workbench-catalog.ts";
import { workbenchSampleMaterialKey } from "../../../packages/contracts/src/workbenches.ts";
import type { ChatAttachment } from "./ComposerAttachments.tsx";
import {
  attachmentName,
  attachmentPathKey,
  splitComposerAttachments,
} from "./attachment-paths.ts";

export type ReplyFileSources = {
  files: readonly ChatAttachment[];
  open: (file: ChatAttachment) => void;
};

export function conversationFileSources(
  runs: readonly Pick<RunView, "inputs">[],
) {
  const selected = new Map<string, { file: ChatAttachment; since: string }>();
  for (const run of runs) {
    for (const input of run.inputs) {
      if (input.delivery !== "delivered") continue;
      const files = [
        ...(input.sampleMaterials ?? []),
        ...splitComposerAttachments(input.text).paths,
      ];
      for (const file of files) {
        const key =
          typeof file === "string" || file.kind === "file"
            ? attachmentPathKey(typeof file === "string" ? file : file.path)
            : workbenchSampleMaterialKey(file);
        const previous = selected.get(key);
        if (!previous || previous.since > input.createdAt)
          selected.set(key, { file, since: input.createdAt });
      }
    }
  }
  return [...selected.values()];
}

function localSpelling(value: string) {
  if (
    /^[a-z][\w+.-]*:/i.test(value) &&
    !/^(?:[a-z]:[\\/]|workbench-attachment:)/i.test(value)
  ) {
    if (!/^file:\/\//i.test(value)) return;
    try {
      const uri = new URL(value);
      if (uri.username || uri.password || uri.port || uri.search || uri.hash)
        return;
      const path = decodeURIComponent(uri.pathname);
      value =
        uri.hostname && uri.hostname !== "localhost"
          ? "\\\\" + uri.hostname + path.replaceAll("/", "\\")
          : path.replace(/^\/(?=[A-Za-z]:\/)/, "");
    } catch {
      return;
    }
  }
  if (
    !value ||
    /[\u0000-\u001f\u007f]/.test(value) ||
    value.split(/[\\/]/).includes("..")
  )
    return;
  return attachmentPathKey(value).replace(/^\.\//, "");
}

export function citationFileName(target: string) {
  const path = localSpelling(target);
  return path && /[^\\/]/.test(path) ? attachmentName(path) : "";
}

export function citedFileIndex(
  target: string,
  files: readonly ChatAttachment[],
  markdownLink = false,
): number {
  const literal = localSpelling(target);
  if (!literal) return -1;
  const spellings = [literal];
  // Markdown encodes paths as URLs. A literal '%' can itself be part of a filename.
  if (markdownLink && !/^file:/i.test(target) && /%[\dA-F]{2}/i.test(target)) {
    try {
      const decoded = localSpelling(decodeURIComponent(target));
      if (decoded && decoded !== literal) spellings.push(decoded);
    } catch {
      /* Use the literal spelling. */
    }
  }
  for (const spelling of spellings) {
    const paths = files.map((file) =>
      localSpelling(typeof file === "string" ? file : file.path),
    );
    const exact = paths.indexOf(spelling);
    if (exact !== -1) return exact;
    const canonical = spelling.normalize("NFC");
    const portable = canonical.replaceAll("\\", "/");
    const matches = files.flatMap((file, index) => {
      const path = paths[index];
      if (path?.normalize("NFC") === canonical) return [index];
      if (
        !/[\\/]/.test(spelling) &&
        path &&
        attachmentName(path).normalize("NFC") === canonical
      )
        return [index];
      if (typeof file === "string" || file.kind === "file") return [];
      // Reopen the selected resource by its stable identity after a move or an update.
      const bundled = [file.path, resolveBundledSample(file)?.path].some(
        (candidate) => {
          if (!candidate?.startsWith("resources/capabilities/")) return false;
          const local = candidate.normalize("NFC");
          return (
            portable === local ||
            portable.endsWith("/" + local) ||
            portable.endsWith("/dist/" + local.slice("resources/".length))
          );
        },
      );
      return bundled ? [index] : [];
    });
    if (matches.length) return matches.length === 1 ? matches[0] : -1;
  }
  return -1;
}
