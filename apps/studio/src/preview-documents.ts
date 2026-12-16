import type { OutlineSourcePreview } from "../../../packages/contracts/src/product-outline.ts";

interface PreviewIdentity {
  kind: string;
  title: string;
  path: string;
  filePath?: string;
  source?: OutlineSourcePreview;
  url?: string;
}
const fileKey = (tab: PreviewIdentity) =>
  (tab.filePath ?? tab.path).replace(/\\/g, "/");
const fileName = (value: string) =>
  value.split(/[\\/]/).filter(Boolean).pop() ?? value;
const usesFileName = (tab: PreviewIdentity) =>
  ["text", "diff", "asset", "archive"].includes(tab.kind);

/** A feature or catalogue revision changes the selection, not the identity of a saved file. */
export function outlineSourceIdentity(
  projectId: string,
  sourceVersion: string,
  file: string,
): string {
  return "selfme-outline:" + JSON.stringify([projectId, sourceVersion, file]);
}

export function previewTabLabel(
  tab: PreviewIdentity,
  tabs: readonly PreviewIdentity[],
  tr: (source: string) => string = (source) => source,
) {
  const file = usesFileName(tab);
  const title = file ? fileName(fileKey(tab)) : tab.title;
  let parent = "",
    version = "";
  if (file) {
    const peers = tabs.filter(
      (peer) => usesFileName(peer) && fileName(fileKey(peer)) === title,
    );
    const key = fileKey(tab),
      paths = [...new Set(peers.map(fileKey))],
      parts = key.split("/").filter(Boolean);
    if (paths.length > 1)
      for (let depth = 1; depth < parts.length; depth++) {
        const suffix = parts.slice(-depth - 1).join("/");
        if (
          paths.every(
            (other) =>
              other === key ||
              other
                .split("/")
                .filter(Boolean)
                .slice(-depth - 1)
                .join("/") !== suffix,
          )
        ) {
          parent = parts.slice(-depth - 1, -1).join("/");
          break;
        }
      }
    const versions = [
      ...new Set(
        peers
          .filter((peer) => fileKey(peer) === key)
          .map((peer) => peer.source?.sourceVersion ?? ""),
      ),
    ];
    if (versions.length > 1) {
      version = tab.source?.sourceVersion || tr("版本未标注");
      if (/^sha256:[a-f0-9]{64}$/i.test(version)) {
        const hash = version.slice(7);
        let length = 8;
        while (
          length < hash.length &&
          versions.some(
            (other) =>
              other !== tab.source?.sourceVersion &&
              other.replace(/^sha256:/i, "").slice(0, length) ===
                hash.slice(0, length),
          )
        )
          length++;
        version = hash.slice(0, length);
      }
    }
  }
  const location = tab.kind === "web" ? tab.url : fileKey(tab);
  return {
    title,
    parent,
    version,
    accessible: [title, parent, version].filter(Boolean).join(" · "),
    tooltip: [
      ...new Set(
        [
          title,
          tab.source?.description,
          tab.source?.displayPath,
          location,
          tab.source?.sourceVersion
            ? tr("来源版本 {0}").replace("{0}", tab.source.sourceVersion)
            : "",
        ].filter(Boolean),
      ),
    ].join("\n"),
    displayPath: tab.source?.displayPath ?? (file ? fileKey(tab) : ""),
  };
}

/** Keep the entire wrapper, including its independent close control, inside the strip. */
export function previewTabScroll(
  left: number,
  right: number,
  tabLeft: number,
  tabRight: number,
  current: number,
  maximum: number,
): number {
  const shift =
    tabRight > right ? tabRight - right : tabLeft < left ? tabLeft - left : 0;
  return Math.max(0, Math.min(maximum, current + shift));
}
