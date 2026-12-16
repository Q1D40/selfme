import type { Conversation, Project, RunView } from "./contracts.ts";

type NumberedProject = Project & { displayNumber?: number };
type NumberedConversation = Conversation & { displayNumber?: number };
type IdentityRun = Pick<RunView, "id" | "conversationId" | "inputs">;
const clean = (value: string) => value.trim();
function normalizedPath(value: string): string {
  const path = clean(value).replace(/\\/gu, "/");
  const prefix = path.startsWith("//")
    ? "//"
    : path.startsWith("/")
      ? "/"
      : /^[a-z]:\//iu.test(path)
        ? path.slice(0, 3)
        : "";
  const parts: string[] = [];
  for (const part of path.slice(prefix.length).split("/")) {
    if (!part || part === ".") continue;
    if (part === ".." && parts.length && parts.at(-1) !== "..") parts.pop();
    else if (part !== ".." || !prefix) parts.push(part);
  }
  return prefix + parts.join("/");
}
function pathKey(value: string): string {
  const path = normalizedPath(value);
  return /^[a-z]:\//iu.test(path) || path.startsWith("//")
    ? path.toLocaleLowerCase()
    : path;
}
function paths(project: Project): string[] {
  const result = new Map<string, string>();
  for (const value of project.directories ?? [project.path]) {
    if (!value || !/^(?:\/|[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/iu.test(value))
      continue;
    const normalized = normalizedPath(value);
    result.set(pathKey(normalized), normalized);
  }
  return Array.from(result.values()).sort();
}
function numberSuffix(value: number | undefined) {
  return Number.isSafeInteger(value) && value! > 0 ? ` · #${value}` : "";
}
/** Supply the records visible in the same list/menu; unrelated names do not add metadata. */
export function projectMeta(
  project: NumberedProject,
  peers: readonly NumberedProject[],
): string {
  const rivals = peers.filter(
    (other) =>
      other.id !== project.id &&
      clean(other.name).toLocaleLowerCase() ===
        clean(project.name).toLocaleLowerCase(),
  );
  if (!rivals.length) return "";
  const own = paths(project),
    others = rivals.flatMap(paths),
    suffix = numberSuffix(project.displayNumber);
  if (!own.length) return `暂无关联目录${suffix}`;
  const maxDepth = Math.max(
    ...own.map((value) => value.split("/").filter(Boolean).length),
  );
  for (let depth = 1; depth <= maxDepth; depth++) {
    const candidates = own
      .map((value) => {
        const parts = value.split("/").filter(Boolean);
        return {
          path: value,
          suffix: parts.slice(-depth).join("/"),
          short: depth < parts.length,
        };
      })
      .filter((candidate) => {
        const ownKey = pathKey(candidate.path)
          .split("/")
          .filter(Boolean)
          .slice(-depth)
          .join("/");
        return others.every(
          (value) =>
            pathKey(value)
              .split("/")
              .filter(Boolean)
              .slice(-depth)
              .join("/") !== ownKey,
        );
      })
      .sort(
        (left, right) =>
          left.suffix.length - right.suffix.length ||
          left.suffix.localeCompare(right.suffix),
      );
    const candidate = candidates[0];
    if (candidate)
      return candidate.short ? `…/${candidate.suffix}` : candidate.path;
  }
  return `${own.length === 1 ? own[0] : `${own.length} 个关联目录`}${suffix}`;
}
export function projectDistinctions(
  peers: readonly NumberedProject[],
): Map<string, string> {
  return new Map(
    peers
      .map((project) => [project.id, projectMeta(project, peers)])
      .filter((entry) => entry[1]) as Array<[string, string]>,
  );
}
function title(conversation: Conversation): string {
  return conversation.title.trim() || "新对话";
}
function summaries(
  conversation: Conversation,
  runs: readonly IdentityRun[],
): string[] {
  const heading = title(conversation).replace(/\s+/gu, " ").trim();
  const seenInputs = new Set<string>(),
    result = new Set<string>();
  for (const run of runs) {
    if ((run.conversationId ?? run.id) !== conversation.id) continue;
    for (const input of run.inputs) {
      if (seenInputs.has(input.id)) continue;
      seenInputs.add(input.id);
      const value = input.text.replace(/\s+/gu, " ").trim();
      if (value && value !== heading) result.add(value);
    }
  }
  return Array.from(result);
}
function created(conversation: Conversation, precision: number): string {
  const date = new Date(conversation.createdAt);
  if (!Number.isFinite(date.getTime()) || date.getTime() <= 0) return "";
  const pad = (value: number, length = 2) =>
    String(value).padStart(length, "0");
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}${precision > 0 ? `:${pad(date.getSeconds())}` : ""}${precision > 1 ? `.${pad(date.getMilliseconds(), 3)}` : ""}`;
}
/** Identity hints describe actual user input, creation time or a durable display number. */
export function conversationHint(
  conversation: NumberedConversation,
  peers: readonly NumberedConversation[],
  runs: readonly IdentityRun[] = [],
): string {
  const rivals = peers.filter(
    (other) =>
      other.id !== conversation.id &&
      other.projectId === conversation.projectId &&
      title(other) === title(conversation),
  );
  if (!rivals.length) return "";
  const otherSummaries = rivals.map((other) => summaries(other, runs));
  const summary = summaries(conversation, runs).find(
    (value) => !otherSummaries.some((values) => values.includes(value)),
  );
  if (summary) return summary;
  for (let precision = 0; precision < 3; precision++) {
    const value = created(conversation, precision);
    if (value && !rivals.some((other) => created(other, precision) === value))
      return `创建于 ${value}`;
  }
  return Number.isSafeInteger(conversation.displayNumber) &&
    conversation.displayNumber! > 0
    ? `记录 #${conversation.displayNumber}`
    : "";
}
