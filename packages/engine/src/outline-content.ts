import { createHash } from "node:crypto";
import path from "node:path";
import type {
  OutlineFeature,
  OutlineSnapshot,
} from "../../contracts/src/product-outline.ts";
import type { FileBaseline } from "./file-observation.ts";
import type { Store } from "./store.ts";

const documents = new Set([
  ".md",
  ".mdx",
  ".markdown",
  ".txt",
  ".doc",
  ".docx",
  ".pdf",
  ".rtf",
  ".odt",
]);
const designs = new Set([
  ".svg",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".avif",
  ".heic",
  ".tif",
  ".tiff",
  ".psd",
  ".fig",
  ".sketch",
  ".xd",
]);
const html = new Set([".html", ".htm"]);
const code = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".ts",
  ".tsx",
  ".vue",
  ".svelte",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".swift",
  ".kt",
  ".c",
  ".cpp",
  ".cs",
  ".rb",
  ".php",
]);
export const outlineResourceExtensions = new Set([
  ...[...documents].filter(
    (ext) => ![".md", ".mdx", ".markdown", ".txt"].includes(ext),
  ),
  ...[...designs].filter((ext) => ext !== ".svg"),
]);
const designLocation =
  /(?:^|[\\/ _.\-])(?:designs?|mockups?|prototypes?|wireframes?|设计稿?|原型|线框)(?:$|[\\/ _.\-])/iu;
const supportDocument =
  /^(?:README|CHANGELOG|LICENSE|CONTRIBUTING|AGENTS|CLAUDE|GEMINI)(?:\.|$)/i;
const codeDeclaration =
  /\b(?:export|class|function|interface|struct|def|fn|func)\b/;
const smallTalk =
  /^(?:你好|您好|嗨|哈喽|早上好|早安|晚上好|谢谢(?:你)?|多谢|收到|好的?|嗯+|再见|hi|hello|hey|thanks|thank you|good (?:morning|evening)|ok(?:ay)?|bye)[\p{P}\s]*$/iu;
type Group = OutlineSnapshot["groups"][number];

function stableId(kind: string, identity: string): string {
  return (
    kind +
    ":" +
    createHash("sha256").update(identity).digest("hex").slice(0, 20)
  );
}

function label(text: string, limit = 240): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= limit ? flat : flat.slice(0, limit - 1).trimEnd() + "…";
}

function feature(
  value: Pick<OutlineFeature, "id" | "title" | "summary"> &
    Partial<Pick<OutlineFeature, "kind" | "references" | "evidence">>,
): OutlineFeature {
  return {
    behavior: [],
    limits: [],
    checks: [],
    relatedIds: [],
    evidence: [],
    ...value,
  };
}

function documentSections(file: string, content: string): Group {
  const filename = path.basename(file);
  const sections: { title: string; lines: string[] }[] = [];
  let section = { title: filename, lines: [] as string[] };
  let title = filename,
    fence = "";
  const lines = content.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex(
      (line, index) => index > 0 && /^(?:---|\.\.\.)$/.test(line.trim()),
    );
    if (end > 0) lines.splice(0, end + 1);
  }
  for (const line of lines) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (
      marker &&
      (!fence || (marker[0] === fence[0] && marker.length >= fence.length))
    ) {
      fence = fence ? "" : marker;
      continue;
    }
    if (fence) continue;
    const heading = /^ {0,3}(#{1,6})[ \t]+(.+?)\s*#*\s*$/.exec(line);
    if (!heading) {
      if (line.trim()) section.lines.push(line.trim());
      continue;
    }
    if (section.title !== filename || section.lines.length)
      sections.push(section);
    const next = label(heading[2]);
    if (title === filename && heading[1] === "#") title = next || filename;
    section = { title: next || filename, lines: [] };
  }
  if (section.lines.length || !sections.length) sections.push(section);
  const readable = sections.filter(
    (item) => item.lines.length || item.title !== title,
  );
  const seen = new Map<string, number>();
  const group: Group = { id: stableId("document", file), title, features: [] };
  for (const { title: name, lines } of (readable.length
    ? readable
    : sections
  ).slice(0, 12)) {
    const occurrence = (seen.get(name) ?? 0) + 1;
    seen.set(name, occurrence);
    group.features.push(
      feature({
        id: stableId("section", JSON.stringify([file, name, occurrence])),
        kind: "document",
        title: name,
        summary: label(lines.slice(0, 4).join(" "), 500),
        references: [{ kind: "resource", purpose: "document", path: file }],
      }),
    );
  }
  return group;
}

function pageTitle(content: string): string {
  return label(/<(?:title|h1)(?:\s[^>]*)?>([^<]+)</i.exec(content)?.[1] ?? "");
}

export function outlineSourcePriority(file: string, roots: string[]): number {
  const relative =
    roots
      .map((root) => path.relative(root, file))
      .find((name) => !name.startsWith("..") && !path.isAbsolute(name)) ?? file;
  const name = path.basename(relative).toLowerCase();
  if (/^readme(?:\.|$)/.test(name)) return 0;
  if (
    /^(package\.json|cargo\.toml|pyproject\.toml|go\.mod|pom\.xml|build\.gradle|composer\.json)$/.test(
      name,
    )
  )
    return 1;
  if (
    /^(app|index|main|server)\.(?:[cm]?[jt]sx?|py|rs|go|java|swift|kt|html)$/.test(
      name,
    )
  )
    return 2;
  if (/(^|[/\\])(src|app|lib|pages|components)([/\\]|$)/.test(relative))
    return 3;
  if (
    /(^|[/\\])(tests?|specs?|scripts)([/\\]|$)/.test(relative) ||
    /(?:lock|\.test\.|\.spec\.)/.test(name)
  )
    return 6;
  if (/\.css$|\.scss$/.test(name)) return 5;
  return 4;
}

function implementation(
  file: string,
  content: string,
  root: string,
  sourceVersion: string,
): OutlineFeature {
  const name = path.basename(file);
  const title =
    (html.has(path.extname(file).toLowerCase()) && pageTitle(content)) || name;
  const lines = content.split(/\r?\n/);
  const quote = (
    lines.find(
      (line) => /<title(?:\s|>)/i.test(line) || codeDeclaration.test(line),
    ) ??
    lines.find((line) => line.trim()) ??
    ""
  )
    .trim()
    .slice(0, 400);
  return feature({
    id: stableId("implementation", file),
    title,
    summary: path.relative(root, file),
    evidence: [{ label: title, path: file, content: quote, sourceVersion }],
  });
}

function isInRoot(file: string, root: string) {
  const relative = path.relative(root, file);
  return (
    !path.isAbsolute(relative) &&
    relative !== ".." &&
    !relative.startsWith(".." + path.sep)
  );
}

function isDesignMaterial(file: string, root: string): boolean {
  return designLocation.test(
    path.join(path.basename(root), path.relative(root, file)),
  );
}

function workRecords(
  store: Store,
  projectId: string,
  roots: string[],
): OutlineFeature[] {
  const conversations = new Map(
    store.conversations(projectId).map((item) => [item.id, item]),
  );
  const entries: OutlineFeature[] = [];
  for (const run of store.runs(projectId)) {
    const conversation = conversations.get(run.conversationId ?? run.id);
    if (
      run.status !== "completed" ||
      run.agent ||
      run.experience ||
      run.outlineContext ||
      run.evolution?.kind === "control" ||
      !conversation ||
      conversation.deletedAt ||
      (conversation.scopeId ?? conversation.projectId) !== projectId ||
      (conversation.executionEpoch ?? 0) !== (run.executionEpoch ?? 0)
    )
      continue;
    const delivery =
      run.artifacts
        ?.filter((item) =>
          item.path
            ? roots.some((root) => isInRoot(item.path!, root))
            : !!item.url,
        )
        .slice(0, 4) ?? [];
    if (!delivery.length && smallTalk.test(run.goal.trim())) continue;
    const reply = store.lastCompletedReply(run.id);
    const summary = label(
      reply?.text || (delivery.length ? run.summary : ""),
      800,
    );
    if (!summary && !delivery.length) continue;
    const entry = feature({
      id: "work:" + run.id,
      kind: "result",
      title: label(run.goal.split(/\r?\n/, 1)[0]) || conversation.title,
      summary: summary || delivery.map((item) => item.title).join("、"),
      references: [
        ...delivery.map((item) => ({
          kind: "resource" as const,
          path: (item.path ?? item.url)!,
          purpose:
            item.kind === "preview"
              ? ("prototype" as const)
              : ("result" as const),
        })),
        ...(reply
          ? [{ kind: "conversation" as const, runId: run.id, itemId: reply.id }]
          : []),
      ],
    });
    entries.push(entry);
    if (entries.length === 24) break;
  }
  return entries;
}

function isLocalGroup(group: Group): boolean {
  return (
    ["recent-work", "implementation-files", "design-materials"].includes(
      group.id,
    ) || group.id.startsWith("document:")
  );
}

/** Preserve authored functional entries only while their actual cited material is still available. */
function retainedFunctions(
  previous: OutlineSnapshot | null,
  baseline: FileBaseline,
  sourceVersion: string,
) {
  const groups = previous?.groups.filter((group) => !isLocalGroup(group)) ?? [];
  if (previous?.sourceVersion === sourceVersion) return groups;
  const retained = groups.flatMap((group) => {
    const features = group.features.filter(
      (item) =>
        item.evidence.length &&
        item.evidence.every((evidence) =>
          baseline.files.get(evidence.path)?.content.includes(evidence.content),
        ),
    );
    return features.length ? [{ ...group, features }] : [];
  });
  const ids = new Set(
    retained.flatMap((group) => group.features.map((item) => item.id)),
  );
  return retained.map((group) => ({
    ...group,
    features: group.features.map((item) => ({
      ...item,
      evidence: item.evidence.map((evidence) => ({
        ...evidence,
        sourceVersion,
      })),
      relatedIds: item.relatedIds.filter((id) => ids.has(id)),
    })),
  }));
}

/** The automatic outline is grounded in local material and completed records for this project. */
export function outlineContent(
  store: Store,
  projectId: string,
  baseline: FileBaseline,
  sourceVersion: string,
  previous: OutlineSnapshot | null,
  analyzed = previous,
): OutlineSnapshot | null {
  const files = [...baseline.files.entries()].filter(([, entry]) =>
    entry.content.trim(),
  );
  const functional = retainedFunctions(analyzed, baseline, sourceVersion);
  const software = files
    .filter(([file, entry]) => {
      const ext = path.extname(file).toLowerCase(),
        relative = path.relative(entry.root, file);
      return (
        (code.has(ext) ||
          (html.has(ext) && !isDesignMaterial(file, entry.root))) &&
        !/(?:^|[\\/])(?:__tests__|tests?|fixtures)(?:[\\/]|$)|\.(?:test|spec|config|d)\.[^.]+$/i.test(
          relative,
        )
      );
    })
    .sort(
      ([a], [b]) =>
        outlineSourcePriority(a, baseline.roots) -
          outlineSourcePriority(b, baseline.roots) || a.localeCompare(b),
    );
  const hasImplementation = functional.length > 0 || software.length > 0;
  const docs = files.filter(
    ([file, entry]) =>
      (documents.has(path.extname(file).toLowerCase()) ||
        /^README$/i.test(path.basename(file))) &&
      (!hasImplementation || !supportDocument.test(path.basename(file))) &&
      !isDesignMaterial(file, entry.root),
  );
  const readme = hasImplementation
    ? files.find(([file]) => /^README(?:\.|$)/i.test(path.basename(file)))
    : undefined;
  const assets = [...files, ...(baseline.resources ?? [])];
  const designFiles = assets.filter(([file, entry]) => {
    const ext = path.extname(file).toLowerCase(),
      explicit = isDesignMaterial(file, entry.root);
    return (
      (html.has(ext) && explicit) ||
      (designs.has(ext) &&
        (explicit ||
          !hasImplementation ||
          [".fig", ".sketch", ".xd", ".psd"].includes(ext))) ||
      (documents.has(ext) && explicit)
    );
  });
  const otherDocs = [...(baseline.resources ?? [])].filter(
    ([file, entry]) =>
      documents.has(path.extname(file).toLowerCase()) &&
      !isDesignMaterial(file, entry.root),
  );
  const groups = [...functional];
  if (!functional.length && software.length)
    groups.push({
      id: "implementation-files",
      title: "实现入口",
      features: software
        .slice(0, 18)
        .map(([file, { root, content }]) =>
          implementation(file, content, root, sourceVersion),
        ),
    });
  if (readme) groups.push(documentSections(readme[0], readme[1].content));
  for (const [file, value] of [...docs, ...otherDocs].slice(0, 12)) {
    groups.push(
      documentSections(file, "content" in value ? value.content : ""),
    );
  }
  if (designFiles.length)
    groups.push({
      id: "design-materials",
      title: "设计资料",
      features: designFiles.slice(0, 18).map(([file, item]) =>
        feature({
          id: stableId("design", file),
          kind: "design",
          title:
            ("content" in item &&
              html.has(path.extname(file).toLowerCase()) &&
              pageTitle(item.content)) ||
            path.basename(file),
          summary: path.relative(item.root, file),
          references: [
            {
              kind: "resource",
              path: file,
              purpose: html.has(path.extname(file).toLowerCase())
                ? "prototype"
                : "design",
            },
          ],
        }),
      ),
    });
  const results = workRecords(store, projectId, baseline.roots);
  if (results.length)
    groups.push({ id: "recent-work", title: "近期工作", features: results });
  if (!groups.length) return null;
  const previousFeatures = new Map(
    previous?.groups.flatMap((group) =>
      group.features.map((item) => [item.id, item]),
    ) ?? [],
  );
  for (const group of groups.filter(isLocalGroup))
    for (const item of group.features)
      item.checks = previousFeatures.get(item.id)?.checks ?? item.checks;
  const hasDocument = docs.length + otherDocs.length > 0,
    hasDesign = designFiles.length > 0;
  const types =
    Number(hasImplementation) + Number(hasDocument) + Number(hasDesign);
  return {
    kind:
      types > 1
        ? "mixed"
        : hasDesign
          ? "design"
          : hasDocument
            ? "document"
            : hasImplementation
              ? undefined
              : "recap",
    sourceVersion,
    checkedAt: Date.now(),
    summary: functional.length ? (analyzed?.summary ?? "") : "",
    groups,
    coverage: {
      partial: baseline.partial,
      files: baseline.files.size + (baseline.resources?.size ?? 0),
      omitted: baseline.omitted,
    },
  };
}

export function hasImplementationOutline(
  snapshot: OutlineSnapshot | null,
): boolean {
  return (
    snapshot?.groups.some(
      (group) => group.id === "implementation-files" || !isLocalGroup(group),
    ) ?? false
  );
}

export function analyzedOutline(
  snapshot: OutlineSnapshot | null,
): OutlineSnapshot | null {
  if (!snapshot) return null;
  const groups = snapshot.groups.filter((group) => !isLocalGroup(group));
  return groups.length ? { ...snapshot, groups } : null;
}
