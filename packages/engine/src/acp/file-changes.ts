import {
  constants,
  openSync,
  closeSync,
  fstatSync,
  readSync,
  realpathSync,
  lstatSync,
} from "node:fs";
import path from "node:path";
import { createTwoFilesPatch } from "diff";
import type { NativeItem } from "../store.ts";
import { captureFiles, type FileBaseline } from "../file-observation.ts";

type Value = Record<string, unknown>;
type Snapshot = { path: string; text: string | null };
const object = (v: unknown): Value =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Value) : {};
const inside = (root: string, target: string) => {
  const relative = path.relative(root, target);
  return (
    relative !== ".." &&
    !relative.startsWith(".." + path.sep) &&
    !path.isAbsolute(relative)
  );
};
const LIMIT = 512 * 1024;

/** Bounded filesystem evidence for known native edits when ACP does not supply a diff. */
export class AcpFileChanges {
  constructor(private source: string) {}
  private before = new Map<string, Snapshot>();
  private seen = new Set<string>();
  private baseline: FileBaseline | null = null;
  async capture(cwd: string, roots: string[]) {
    this.before.clear();
    this.seen.clear();
    this.baseline = await captureFiles([cwd, ...roots]);
  }
  private previous(filename: string): Snapshot | undefined {
    const value = this.baseline?.files.get(filename);
    if (value) return { path: filename, text: value.content };
    let location = filename;
    for (;;) {
      const parent = path.dirname(location),
        names = this.baseline?.directories.get(parent);
      if (names)
        return names.has(path.basename(location))
          ? undefined
          : { path: filename, text: null };
      if (parent === location) return;
      location = parent;
    }
  }
  private read(
    filename: string,
    cwd: string,
    roots: string[],
  ): Snapshot | undefined {
    let descriptor: number | undefined;
    try {
      const allowed = [cwd, ...roots]
        .filter(path.isAbsolute)
        .map((r) => realpathSync(r));
      const root = allowed.find((r) => inside(r, filename));
      if (
        !root ||
        path
          .relative(root, filename)
          .split(path.sep)
          .some((p) => p.startsWith(".") || p === "node_modules")
      )
        return;
      // The nearest existing parent must also be physically inside an allowed root.
      let parent = path.dirname(filename);
      for (;;) {
        try {
          parent = realpathSync(parent);
          break;
        } catch (e) {
          if (
            (e as NodeJS.ErrnoException).code !== "ENOENT" ||
            parent === path.dirname(parent)
          )
            return;
          parent = path.dirname(parent);
        }
      }
      if (!allowed.some((r) => inside(r, parent))) return;
      let before;
      try {
        before = lstatSync(filename);
        if (!before.isFile() || before.isSymbolicLink() || before.size > LIMIT)
          return;
        descriptor = openSync(
          filename,
          constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
        );
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT")
          return { path: filename, text: null };
        return;
      }
      const stat = fstatSync(descriptor);
      if (
        !stat.isFile() ||
        stat.size > LIMIT ||
        stat.ino !== before.ino ||
        stat.dev !== before.dev ||
        !allowed.some((r) => inside(r, realpathSync(filename)))
      )
        return;
      const bytes = Buffer.alloc(LIMIT + 1);
      let size = 0;
      while (size <= LIMIT) {
        const count = readSync(
          descriptor,
          bytes,
          size,
          bytes.length - size,
          null,
        );
        if (!count) break;
        size += count;
      }
      const after = fstatSync(descriptor);
      if (
        size > LIMIT ||
        size !== stat.size ||
        after.size !== stat.size ||
        after.mtimeMs !== stat.mtimeMs ||
        bytes.subarray(0, size).includes(0)
      )
        return;
      return {
        path: filename,
        text: new TextDecoder("utf-8", { fatal: true }).decode(
          bytes.subarray(0, size),
        ),
      };
    } catch {
      return;
    } finally {
      if (descriptor !== undefined) closeSync(descriptor);
    }
  }
  project(call: Value, cwd: string, roots: string[]): NativeItem | undefined {
    const id = typeof call.toolCallId === "string" ? call.toolCallId : "";
    const input = object(call.rawInput);
    const filename =
      typeof input.path === "string"
        ? path.resolve(cwd, input.path)
        : typeof input.file_path === "string"
          ? path.resolve(cwd, input.file_path)
          : typeof input.filePath === "string"
            ? path.resolve(cwd, input.filePath)
            : "";
    if (
      !["edit", "delete"].includes(String(call.kind)) ||
      !id ||
      !filename ||
      (Array.isArray(call.selfmeDiffs) && call.selfmeDiffs.length)
    )
      return;
    if (!this.seen.has(id) && this.seen.size < 32 && call.status !== "failed") {
      this.seen.add(id);
      // ACP events can arrive after the filesystem action; capture before the model turn.
      const snapshot = this.previous(filename);
      if (snapshot) this.before.set(id, snapshot);
    }
    if (call.status !== "completed") return;
    const before = this.before.get(id);
    if (!before || before.path !== filename) return;
    const after = this.read(filename, cwd, roots);
    if (!after || before.text === after.text) return;
    const root = this.baseline?.roots.find((r) => inside(r, filename));
    if (root && after.text !== null)
      this.baseline!.files.set(filename, { root, content: after.text });
    else this.baseline?.files.delete(filename);
    const type =
      before.text === null ? "add" : after.text === null ? "delete" : "update";
    return {
      id,
      type: "fileChange",
      status: "completed",
      source: this.source,
      changes: [
        {
          path: filename,
          kind: { type },
          diff: createTwoFilesPatch(
            filename,
            filename,
            before.text ?? "",
            after.text ?? "",
          ),
          ...(type === "add" ? { content: after.text } : {}),
        },
      ],
      native: call,
      observation: { kind: "bounded-file-comparison", matchedToolCallId: id },
    };
  }
}
