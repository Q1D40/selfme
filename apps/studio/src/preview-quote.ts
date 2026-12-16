import type { ComposerReferenceSource } from "../../../packages/contracts/src/composer-references.ts";
import type { PreviewDocument } from "./PreviewPanel.tsx";

type Translate = (source: string, ...values: Array<string | number>) => string;

export function previewReference(
  tab: PreviewDocument & { projectId?: string },
  projectId?: string,
  location?: string,
  excerpt?: string,
  currentUrl?: string,
): ComposerReferenceSource | undefined {
  if (tab.sampleFile || tab.kind === "notice") return;
  const source = tab.localSource;
  const directWeb = tab.kind === "web" && !tab.filePath;
  let path =
    tab.filePath ?? (tab.kind === "web" ? currentUrl || tab.url : tab.path);
  if (directWeb) {
    try {
      const url = new URL(path);
      if (
        !["https:", "http:"].includes(url.protocol) ||
        url.username ||
        url.password
      )
        return;
      path = url.href;
    } catch {
      return;
    }
  }
  if (!path) return;
  // A preview may be retained while the selected conversation changes. Attribute
  // it to its actual owner, never to the conversation receiving the excerpt.
  const owner =
    tab.projectId ||
    (source?.kind === "link" ? source.projectId : undefined) ||
    projectId;
  if (tab.workflowReceipt && tab.kind === "markdown") {
    return {
      kind: "resource",
      id: tab.path,
      label: (location ? tab.title + " · " + location : tab.title).slice(
        0,
        512,
      ),
      ...(owner && { projectId: owner }),
      ...(location && { location }),
      excerpt: (excerpt ?? tab.content)
        .slice(0, 2000)
        .replace(/[\uD800-\uDBFF]$/u, ""),
    };
  }
  const delivered =
    source?.kind === "artifact"
      ? source
      : tab.kind === "web" && tab.service
        ? { artifactId: tab.service.artifactId, runId: tab.service.runId }
        : undefined;
  const revision =
    (tab.kind === "text" && tab.source?.sourceVersion) ||
    ("fileStamp" in tab && tab.fileStamp) ||
    undefined;
  const file = directWeb
    ? tab.title
    : (path.split(/[\\/]/).filter(Boolean).at(-1) ?? tab.title);
  const savedText =
    excerpt ??
    (tab.kind === "diff" || (tab.kind === "text" && !!tab.currentFile)
      ? tab.content.slice(0, 800).replace(/[\uD800-\uDBFF]$/u, "")
      : undefined);
  return {
    kind: delivered ? "artifact" : "resource",
    id: delivered?.artifactId ?? (directWeb ? path : tab.path),
    label: (location ? file + " · " + location : file).slice(0, 512),
    ...(delivered ? { runId: delivered.runId } : {}),
    ...(owner ? { projectId: owner } : {}),
    path,
    ...(revision ? { revision } : {}),
    ...(location ? { location } : {}),
    ...(savedText ? { excerpt: savedText } : {}),
  };
}

const asElement = (node: Node) =>
  node instanceof Element ? node : node.parentElement;

export function previewRange(
  range: Range,
  tr: Translate,
): { excerpt: string; location?: string } | undefined {
  const start = asElement(range.startContainer);
  const end = asElement(range.endContainer);
  if (!start || !end || start.closest("[hidden]") || end.closest("[hidden]"))
    return;
  const lines = start.closest(".code-preview-lines");
  let text: string, location: string | undefined;
  if (
    lines &&
    lines.contains(end) &&
    start.closest(".code-preview-code") &&
    end.closest(".code-preview-code")
  ) {
    const content = range.cloneContents();
    content
      .querySelectorAll(
        ".code-preview-number,.code-preview-sign,[aria-hidden=true]",
      )
      .forEach((element) => element.remove());
    const code = [...content.querySelectorAll(".code-preview-code")];
    text =
      code.length > 1
        ? code.map((node) => node.textContent ?? "").join("\n")
        : (content.textContent ?? "");
    const first = start.closest<HTMLElement>("[data-line]")?.dataset.line;
    const last = end.closest<HTMLElement>("[data-line]")?.dataset.line;
    if (first && last)
      location =
        first === last
          ? tr("第 {0} 行", first)
          : tr("第 {0}–{1} 行", first, last);
  } else {
    const region = start.closest(
      ".docs-content,.resource-pdf-sheet .textLayer,.resource-data-table,.resource-tree",
    );
    if (!region?.contains(end)) return;
    const page = region.closest<HTMLElement>(".resource-pdf-sheet")?.dataset
      .quotePage;
    if (page) location = tr("第 {0} 页", page);
    text = range.toString();
  }
  const clean = text.trim();
  if (!clean) return;
  return {
    excerpt:
      clean.length <= 2000
        ? clean
        : clean
            .slice(0, 1999)
            .replace(/[\uD800-\uDBFF]$/u, "")
            .trimEnd() + "…",
    location,
  };
}
