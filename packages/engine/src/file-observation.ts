import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { createTwoFilesPatch } from "diff";

export const OBSERVATION_LIMITS = Object.freeze({
  files: 400,
  entries: 6000,
  bytes: 4 * 1024 * 1024,
  fileBytes: 64 * 1024,
  characters: 50000,
  milliseconds: 1200,
  changes: 60,
});
const excluded = new Set([
  "node_modules",
  "vendor",
  "dist",
  "build",
  "release",
  "coverage",
  "target",
  "Pods",
  "__pycache__",
]);
const extensions = new Set([
  ".txt",
  ".md",
  ".mdx",
  ".markdown",
  ".json",
  ".jsonc",
  ".yaml",
  ".yml",
  ".toml",
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".ts",
  ".tsx",
  ".vue",
  ".svelte",
  ".html",
  ".htm",
  ".css",
  ".scss",
  ".less",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".swift",
  ".kt",
  ".sh",
  ".sql",
  ".xml",
  ".svg",
  ".csv",
  ".c",
  ".h",
  ".cpp",
  ".hpp",
  ".cs",
  ".rb",
  ".php",
]);
const contained = (root: string, file: string) => {
  const relative = path.relative(root, file);
  return (
    !relative ||
    (!relative.startsWith(".." + path.sep) &&
      relative !== ".." &&
      !path.isAbsolute(relative))
  );
};
export interface FileBaseline {
  roots: string[];
  files: Map<string, { root: string; content: string }>;
  directories: Map<string, Set<string>>;
  capturedAt: string;
  partial: boolean;
  omitted: number;
  resources?: Map<string, { root: string; size: number; modifiedAt: number }>;
}
export interface ObservedFileChange {
  path: string;
  kind: { type: "add" | "update" | "delete" };
  operation: "create" | "update" | "delete";
  diff: string;
  content?: string;
}

export interface ObservationScope {
  projectId: string;
  cwd: string;
  executionEpoch: number;
  roots: readonly string[];
}
export interface FileObservationCheckpoint {
  schema: 1;
  id: string;
  projectId: string;
  cwd: string;
  executionEpoch: number;
  turnId: string | null;
  baseline: {
    roots: string[];
    files: Array<[string, { root: string; content: string }]>;
    directories: Array<[string, string[]]>;
    capturedAt: string;
    partial: boolean;
    omitted: number;
  };
}

export function fileObservationCheckpoint(
  id: string,
  scope: ObservationScope,
  baseline: FileBaseline,
): FileObservationCheckpoint {
  return {
    schema: 1,
    id,
    projectId: scope.projectId,
    cwd: scope.cwd,
    executionEpoch: scope.executionEpoch,
    turnId: null,
    baseline: {
      ...baseline,
      files: [...baseline.files],
      directories: [...baseline.directories].map(([directory, names]) => [
        directory,
        [...names],
      ]),
    },
  };
}

/** A checkpoint is private state, but still needs bounds and scope checks on recovery. */
export function restoreFileObservation(
  value: unknown,
  scope: ObservationScope,
): { checkpoint: FileObservationCheckpoint; baseline: FileBaseline } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entry = value as FileObservationCheckpoint,
    raw = entry.baseline;
  if (
    entry.schema !== 1 ||
    typeof entry.id !== "string" ||
    !/^[a-z0-9-]{1,80}$/i.test(entry.id) ||
    entry.projectId !== scope.projectId ||
    entry.cwd !== scope.cwd ||
    entry.executionEpoch !== scope.executionEpoch ||
    !(
      entry.turnId === null ||
      (typeof entry.turnId === "string" && entry.turnId.length <= 500)
    ) ||
    !raw ||
    typeof raw !== "object" ||
    !Array.isArray(raw.roots) ||
    !raw.roots.length ||
    raw.roots.length > 100 ||
    !raw.roots.every(
      (root) =>
        typeof root === "string" &&
        path.isAbsolute(root) &&
        path.resolve(root) === root &&
        scope.roots.includes(root),
    ) ||
    !Array.isArray(raw.files) ||
    raw.files.length > OBSERVATION_LIMITS.files ||
    !Array.isArray(raw.directories) ||
    raw.directories.length > OBSERVATION_LIMITS.entries ||
    typeof raw.capturedAt !== "string" ||
    !Number.isFinite(Date.parse(raw.capturedAt)) ||
    typeof raw.partial !== "boolean" ||
    !Number.isSafeInteger(raw.omitted) ||
    raw.omitted < 0
  )
    return null;
  let bytes = 0,
    names = 0;
  const files = new Map<string, { root: string; content: string }>(),
    directories = new Map<string, Set<string>>();
  for (const record of raw.files) {
    if (!Array.isArray(record) || record.length !== 2) return null;
    const [location, file] = record;
    if (
      typeof location !== "string" ||
      !path.isAbsolute(location) ||
      path.resolve(location) !== location ||
      !file ||
      typeof file !== "object" ||
      !raw.roots.includes(file.root) ||
      !contained(file.root, location) ||
      typeof file.content !== "string" ||
      file.content.length > OBSERVATION_LIMITS.characters ||
      Buffer.byteLength(file.content) > OBSERVATION_LIMITS.fileBytes ||
      files.has(location)
    )
      return null;
    bytes += Buffer.byteLength(file.content);
    if (bytes > OBSERVATION_LIMITS.bytes) return null;
    files.set(location, file);
  }
  for (const record of raw.directories) {
    if (!Array.isArray(record) || record.length !== 2) return null;
    const [location, children] = record;
    if (
      typeof location !== "string" ||
      !path.isAbsolute(location) ||
      path.resolve(location) !== location ||
      !raw.roots.some((root) => contained(root, location)) ||
      !Array.isArray(children) ||
      !children.every(
        (name) =>
          typeof name === "string" &&
          name.length > 0 &&
          name.length <= 255 &&
          name !== "." &&
          name !== ".." &&
          !/[\/\\]/.test(name),
      ) ||
      directories.has(location)
    )
      return null;
    names += children.length;
    if (names > OBSERVATION_LIMITS.entries) return null;
    directories.set(location, new Set(children));
  }
  return { checkpoint: entry, baseline: { ...raw, files, directories } };
}

/** A bounded, read-only comparison. It does not attribute edits to a command or author. */
export async function captureFiles(
  roots: readonly string[],
  limitsOverride: Partial<Record<keyof typeof OBSERVATION_LIMITS, number>> = {},
  resourceExtensions?: ReadonlySet<string>,
): Promise<FileBaseline> {
  const limits = { ...OBSERVATION_LIMITS, ...limitsOverride };
  const result: FileBaseline = {
    roots: [],
    files: new Map(),
    directories: new Map(),
    capturedAt: new Date().toISOString(),
    partial: false,
    omitted: 0,
  };
  const deadline = Date.now() + limits.milliseconds;
  const resources = resourceExtensions && (result.resources = new Map());
  let bytes = 0,
    entries = 0;
  for (const candidate of new Set(roots)) {
    let root: string;
    try {
      root = await realpath(candidate);
      if (root !== candidate || !(await lstat(root)).isDirectory()) {
        result.partial = true;
        continue;
      }
    } catch {
      result.partial = true;
      continue;
    }
    result.roots.push(root);
    const queue = [root];
    while (queue.length) {
      if (Date.now() > deadline || entries >= limits.entries) {
        result.partial = true;
        break;
      }
      const directory = queue.shift()!;
      let children;
      try {
        if (!contained(root, await realpath(directory))) {
          result.partial = true;
          continue;
        }
        children = await readdir(directory, { withFileTypes: true });
      } catch {
        result.partial = true;
        continue;
      }
      // Record all names before the read budget; an omitted existing file must never become a false "new file".
      if (children.length <= limits.entries - entries)
        result.directories.set(
          directory,
          new Set(children.map((child) => child.name)),
        );
      else result.partial = true;
      children.sort((a, b) => a.name.localeCompare(b.name));
      for (const child of children) {
        entries++;
        if (entries > limits.entries || Date.now() > deadline) {
          result.partial = true;
          break;
        }
        const location = path.join(directory, child.name);
        if (
          child.name.startsWith(".") ||
          child.isSymbolicLink() ||
          excluded.has(child.name)
        ) {
          result.omitted++;
          continue;
        }
        if (child.isDirectory()) {
          queue.push(location);
          continue;
        }
        const extension = path.extname(child.name).toLowerCase();
        if (resources && resourceExtensions?.has(extension) && child.isFile()) {
          if (resources.size >= limits.files) {
            result.partial = true;
            result.omitted++;
            continue;
          }
          try {
            const info = await lstat(location);
            if (
              info.isFile() &&
              info.size > 0 &&
              (await realpath(location)) === location
            )
              resources.set(location, {
                root,
                size: info.size,
                modifiedAt: info.mtimeMs,
              });
          } catch {
            result.partial = true;
            result.omitted++;
          }
          continue;
        }
        if (
          !child.isFile() ||
          (!extensions.has(extension) &&
            !/^(README|LICENSE|CHANGELOG|Makefile|Dockerfile)$/i.test(
              child.name,
            ))
        ) {
          result.omitted++;
          continue;
        }
        if (result.files.has(location)) continue;
        if (result.files.size >= limits.files || bytes >= limits.bytes) {
          result.partial = true;
          result.omitted++;
          continue;
        }
        try {
          const info = await lstat(location);
          if (
            !info.isFile() ||
            info.isSymbolicLink() ||
            info.size > limits.fileBytes ||
            bytes + info.size > limits.bytes
          ) {
            result.partial = true;
            result.omitted++;
            continue;
          }
          const handle = await open(
            location,
            constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
          );
          try {
            const opened = await handle.stat();
            if (
              opened.ino !== info.ino ||
              opened.dev !== info.dev ||
              !contained(root, await realpath(location))
            ) {
              result.partial = true;
              result.omitted++;
              continue;
            }
            const buffer = Buffer.alloc(
              Math.min(info.size + 1, limits.fileBytes + 1),
            );
            const { bytesRead } = await handle.read(
                buffer,
                0,
                buffer.length,
                0,
              ),
              after = await handle.stat();
            if (
              bytesRead !== info.size ||
              after.size !== info.size ||
              after.mtimeMs !== info.mtimeMs ||
              buffer.subarray(0, bytesRead).includes(0)
            ) {
              result.partial = true;
              result.omitted++;
              continue;
            }
            const content = new TextDecoder("utf-8", { fatal: true }).decode(
              buffer.subarray(0, bytesRead),
            );
            if (content.length > limits.characters) {
              result.partial = true;
              result.omitted++;
              continue;
            }
            bytes += bytesRead;
            result.files.set(location, { root, content });
          } finally {
            await handle.close();
          }
        } catch {
          result.partial = true;
          result.omitted++;
        }
      }
    }
  }
  return result;
}

function knownAbsent(before: FileBaseline, file: string): boolean {
  let location = file;
  for (;;) {
    const parent = path.dirname(location),
      names = before.directories.get(parent);
    if (names) return !names.has(path.basename(location));
    if (parent === location) return false;
    location = parent;
  }
}

export async function compareFiles(
  before: FileBaseline,
  nativePaths: ReadonlySet<string> = new Set(),
): Promise<{
  changes: ObservedFileChange[];
  observation: {
    source: "filesystem-comparison";
    before: string;
    after: string;
    partial: boolean;
    omitted: number;
    limits: typeof OBSERVATION_LIMITS;
  };
}> {
  const after = await captureFiles(before.roots),
    changes: ObservedFileChange[] = [];
  let partial = before.partial || after.partial;
  let omitted = before.omitted + after.omitted;
  for (const location of new Set([
    ...before.files.keys(),
    ...after.files.keys(),
  ])) {
    if (nativePaths.has(location)) continue;
    const old = before.files.get(location),
      next = after.files.get(location);
    if (old?.content === next?.content) continue;
    if (!old && !knownAbsent(before, location)) continue;
    if (old && !next) {
      try {
        await lstat(location);
        continue;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") continue;
      }
      if (!after.roots.includes(old.root)) continue;
    }
    if (changes.length >= OBSERVATION_LIMITS.changes) {
      partial = true;
      omitted++;
      continue;
    }
    const root = (next ?? old)!.root,
      relative = path.relative(root, location).split(path.sep).join("/");
    const difference = createTwoFilesPatch(
      old ? "a/" + relative : "/dev/null",
      next ? "b/" + relative : "/dev/null",
      old?.content ?? "",
      next?.content ?? "",
      "",
      "",
      { context: 3, timeout: 100, maxEditLength: 10000 },
    );
    if (!difference) {
      partial = true;
      omitted++;
      continue;
    }
    changes.push({
      path: location,
      kind: { type: !old ? "add" : !next ? "delete" : "update" },
      operation: !old ? "create" : !next ? "delete" : "update",
      diff: difference,
      ...(!old && next ? { content: next.content } : {}),
    });
  }
  return {
    changes,
    observation: {
      source: "filesystem-comparison",
      before: before.capturedAt,
      after: after.capturedAt,
      partial,
      omitted,
      limits: OBSERVATION_LIMITS,
    },
  };
}
