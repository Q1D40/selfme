import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { assertOutputFiles } from "./workspace-copy.ts";

export interface WorkspaceMergeOptions {
  root: string;
  base: string;
  working: string;
  /** Unique to this operation, in a private directory outside all three trees. */
  journal: string;
  files: readonly string[];
  hashes?: Record<string, { before: string | null; after: string }>;
}

export interface WorkspaceMergeResult {
  status: "merged" | "conflict" | "rolledBack" | "recoveryRequired";
  files: string[];
  reason?: string;
  replayed?: boolean;
}

interface Version {
  id: string;
  hash: string;
  mode: number;
}
interface Entry {
  file: string;
  before: Version | null;
  after: Version;
  staged?: string;
}
interface Parent {
  file: string;
  id: string | null;
  created?: boolean;
}
interface Journal {
  version: 1;
  request: string;
  token: string;
  pid: number;
  createdAt: string;
  status: "preparing" | "applying" | WorkspaceMergeResult["status"];
  reason?: string;
  rootId: string;
  scratchId?: string;
  incompleteStaging?: boolean;
  entries: Entry[];
  parents: Parent[];
}

const failure = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const identity = (s: fs.BigIntStats) => String(s.dev) + ":" + String(s.ino);
const stat = (file: string) =>
  fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
const noFollow = fs.constants.O_NOFOLLOW ?? 0;
// Keep synchronous reads within the same per-output limit as workspace-copy.
const maximumBytes = 16 * 1024 * 1024;
const sameData = (a: Version | null, b: Version | null) =>
  a?.hash === b?.hash && a?.mode === b?.mode;
const changed = (e: Entry) => !sameData(e.before, e.after);

function directory(file: string, expected?: string) {
  const s = stat(file);
  if (
    !s?.isDirectory() ||
    (expected &&
      (identity(s) !== expected || fs.realpathSync.native(file) !== file))
  )
    throw Error("目录缺失、被替换或包含链接 " + file);
  return identity(s);
}

function anchor(input: string) {
  if (!path.isAbsolute(input)) throw Error("工作区必须使用绝对路径。");
  const id = directory(input);
  const value = fs.realpathSync.native(input);
  directory(value, id);
  return value;
}

function contains(root: string, file: string) {
  const relative = path.relative(root, file);
  return (
    relative === "" ||
    (!path.isAbsolute(relative) &&
      relative !== ".." &&
      !relative.startsWith(".." + path.sep))
  );
}

function syncDirectory(dir: string) {
  // Node cannot open a directory handle for fsync on Windows.
  if (process.platform === "win32") return;
  const fd = fs.openSync(
    dir,
    fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | noFollow,
  );
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function regular(file: string, links = 1) {
  const s = stat(file);
  if (s && (!s.isFile() || s.nlink > BigInt(links)))
    throw Error("只允许普通文件，拒绝链接或特殊文件 " + file);
  return s;
}

/** Hash the bytes read from a single verified descriptor, including while staging. */
function inspect(file: string, copyTo?: number, links = 1): Version | null {
  const initial = regular(file, links);
  if (!initial) return null;
  if ((initial.mode & 0o7000n) !== 0n)
    throw Error("拒绝带特殊权限的文件 " + file);
  if (initial.size > BigInt(maximumBytes))
    throw Error("项目文件超出独立工作区上限 " + file);
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | noFollow | fs.constants.O_NONBLOCK,
  );
  try {
    const check = () => {
      const current = fs.fstatSync(fd, { bigint: true });
      if (
        !current.isFile() ||
        identity(current) !== identity(initial) ||
        current.size !== initial.size ||
        current.ctimeNs !== initial.ctimeNs ||
        current.mtimeNs !== initial.mtimeNs
      )
        throw Error("读取期间文件已变化 " + file);
    };
    check();
    const sha = createHash("sha256");
    let remaining = Number(initial.size);
    const bytes = Buffer.allocUnsafe(Math.min(64 * 1024, remaining));
    while (remaining) {
      const n = fs.readSync(
        fd,
        bytes,
        0,
        Math.min(bytes.length, remaining),
        null,
      );
      if (!n) throw Error("读取期间文件已缩短 " + file);
      remaining -= n;
      sha.update(bytes.subarray(0, n));
      if (copyTo !== undefined) fs.writeFileSync(copyTo, bytes.subarray(0, n));
    }
    check();
    const end = regular(file, links);
    if (
      !end ||
      identity(end) !== identity(initial) ||
      fs.realpathSync.native(file) !== file
    )
      throw Error("文件已替换 " + file);
    return {
      id: identity(initial),
      hash: sha.digest("hex"),
      mode: Number(initial.mode & 0o777n),
    };
  } finally {
    fs.closeSync(fd);
  }
}

function source(root: string, file: string, copyTo?: number) {
  let current = root;
  directory(root);
  for (const part of file.split("/").slice(0, -1)) {
    current = path.join(current, part);
    if (!stat(current)) return null;
    directory(current);
  }
  return inspect(path.join(root, file), copyTo);
}

function options(input: WorkspaceMergeOptions) {
  assertOutputFiles(input.files);
  const files = [...input.files].sort();
  const root = anchor(input.root),
    base = anchor(input.base),
    working = anchor(input.working);
  const parent = anchor(path.dirname(input.journal));
  const journal = path.join(parent, path.basename(input.journal));
  const trees = [root, base, working];
  if (
    trees.some(
      (dir, i) =>
        contains(dir, journal) ||
        trees.some((other, j) => i !== j && contains(dir, other)),
    )
  )
    throw Error("项目、快照、工作副本和合并日志必须隔离。");
  const hashes = input.hashes;
  if (
    hashes !== undefined &&
    (!hashes ||
      Object.keys(hashes).length !== files.length ||
      files.some(
        (file) =>
          !Object.hasOwn(hashes, file) ||
          (hashes[file].before !== null &&
            !/^[0-9a-f]{64}$/.test(hashes[file].before)) ||
          !/^[0-9a-f]{64}$/.test(hashes[file].after),
      ))
  )
    throw Error("已核验文件清单与合并目标不一致。");
  const request = digest(
    JSON.stringify([
      root,
      base,
      working,
      journal,
      files.map((file) => [
        file,
        hashes && [hashes[file].before, hashes[file].after],
      ]),
    ]),
  );
  const dirs = new Set<string>();
  for (const file of files) {
    const parts = file.split("/");
    for (let i = 1; i < parts.length; i++)
      dirs.add(parts.slice(0, i).join("/"));
  }
  return {
    root,
    base,
    working,
    journal,
    files,
    hashes,
    request,
    dirs: [...dirs],
  };
}
type Options = ReturnType<typeof options>;

// Never replay paths supplied by a journal alone. Bind it to the operation,
// check the persisted snapshot and only accept names from the original plan.
function load(o: Options): Journal | null {
  const info = regular(o.journal, 2);
  if (!info) return null;
  if (info.size > 8n * 1024n * 1024n) throw Error("合并日志大小异常。");
  const fd = fs.openSync(
    o.journal,
    fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | noFollow,
  );
  try {
    const actual = fs.fstatSync(fd, { bigint: true });
    if (
      !actual.isFile() ||
      identity(actual) !== identity(info) ||
      actual.size !== info.size
    )
      throw Error("合并日志身份变化。");
    const bytes = Buffer.alloc(Number(info.size));
    let offset = 0;
    while (offset < bytes.length) {
      const n = fs.readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!n) throw Error("合并日志不完整。");
      offset += n;
    }
    const { data, checksum } = JSON.parse(bytes.toString("utf8")) as {
      data: Journal;
      checksum: string;
    };
    if (
      data.version !== 1 ||
      ![
        "preparing",
        "applying",
        "merged",
        "rolledBack",
        "conflict",
        "recoveryRequired",
      ].includes(data.status) ||
      !Number.isSafeInteger(data.pid) ||
      data.pid <= 0 ||
      checksum !== digest(JSON.stringify(data)) ||
      data.request !== o.request ||
      !/^[a-f0-9-]{36}$/.test(data.token) ||
      data.parents.length !== o.dirs.length ||
      data.parents.some((p, i) => p.file !== o.dirs[i]) ||
      (data.status !== "conflict" && data.entries.length !== o.files.length) ||
      data.entries.some(
        (e, i) =>
          e.file !== o.files[i] ||
          (o.hashes &&
            (o.hashes[e.file].before !== (e.before?.hash ?? null) ||
              o.hashes[e.file].after !== e.after.hash)) ||
          ((data.status === "applying" ||
            data.status === "merged" ||
            data.status === "recoveryRequired") &&
            changed(e) &&
            !e.staged),
      )
    )
      throw Error("合并日志已损坏或不属于本次合并。");
    // A crash may have interrupted the first exclusive publish just before
    // unlinking its temporary name. No other hard link is acceptable.
    if (info.nlink === 2n) {
      const temp = path.join(path.dirname(o.journal), ".merge-" + data.token);
      const alias = regular(temp, 2);
      if (!alias || identity(alias) !== identity(info))
        throw Error("合并日志存在未知硬链接。");
    }
    return data;
  } finally {
    fs.closeSync(fd);
  }
}

function save(o: Options, data: Journal, first = false) {
  const dir = path.dirname(o.journal);
  const temp = path.join(dir, ".merge-" + (first ? data.token : randomUUID()));
  const fd = fs.openSync(temp, "wx", 0o600);
  try {
    try {
      fs.writeFileSync(
        fd,
        JSON.stringify({ data, checksum: digest(JSON.stringify(data)) }),
      );
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (first) fs.linkSync(temp, o.journal);
    else fs.renameSync(temp, o.journal);
  } finally {
    if (stat(temp)) fs.unlinkSync(temp);
  }
  syncDirectory(dir);
}

class Merge {
  constructor(
    readonly o: Options,
    readonly log: Journal,
  ) {}
  get scratch() {
    return path.join(this.o.root, ".selfme-merge-" + this.log.token);
  }
  private original(i: number) {
    return path.join(this.scratch, "old-" + i);
  }
  private staged(i: number) {
    return path.join(this.scratch, "new-" + i);
  }
  private removed(i: number) {
    return path.join(this.scratch, "removed-" + i);
  }
  private target(file: string) {
    directory(this.o.root, this.log.rootId);
    for (const p of this.log.parents) {
      if (!file.startsWith(p.file + "/")) continue;
      if (!p.id) throw Error("上级目录尚未就绪 " + p.file);
      directory(path.join(this.o.root, p.file), p.id);
    }
    return path.join(this.o.root, file);
  }
  private storage() {
    directory(this.o.root, this.log.rootId);
    if (!this.log.scratchId) throw Error("缺少合并暂存目录记录。");
    directory(this.scratch, this.log.scratchId);
  }
  private checkCopies(e: Entry) {
    const before = source(this.o.base, e.file);
    const after = source(this.o.working, e.file);
    if (!sameData(before, e.before) || !sameData(after, e.after))
      throw Error("基线或工作副本已变化 " + e.file);
  }
  private checkTarget(e: Entry, published: boolean) {
    const value = inspect(this.target(e.file), undefined, published ? 2 : 1);
    const expected = published ? e.after : e.before;
    const id = published && changed(e) ? e.staged : e.before?.id;
    if (!sameData(value, expected) || value?.id !== id)
      throw Error("项目文件已变化 " + e.file);
  }
  preflight() {
    const { root, base, working, files, hashes } = this.o;
    for (const p of this.log.parents) {
      const file = path.join(root, p.file);
      if (stat(file)) p.id = directory(file);
    }
    for (const file of files) {
      const before = source(root, file);
      const original = source(base, file);
      const after = source(working, file);
      if (!after) throw Error("工作副本缺少目标文件，不支持自动删除 " + file);
      if (!sameData(before, original)) throw Error("项目与基线有冲突 " + file);
      if (
        hashes &&
        ((original?.hash ?? null) !== hashes[file].before ||
          after.hash !== hashes[file].after)
      )
        throw Error("基线或工作副本与已核验内容不一致 " + file);
      if (before && after.mode !== before.mode)
        throw Error("工作副本更改了原文件权限 " + file);
      this.log.entries.push({ file, before, after });
    }
  }
  prepare() {
    directory(this.o.root, this.log.rootId);
    fs.mkdirSync(this.scratch, { mode: 0o700 });
    this.log.scratchId = directory(this.scratch);
    syncDirectory(this.o.root);
    save(this.o, this.log);
    // Persist the complete set of owned inodes before filling any of them.
    // Recovery can distinguish an interrupted copy from an unrelated entry.
    for (const [i, e] of this.log.entries.entries()) {
      if (!changed(e)) continue;
      this.storage();
      const fd = fs.openSync(this.staged(i), "wx", 0o600);
      try {
        e.staged = identity(fs.fstatSync(fd, { bigint: true }));
      } finally {
        fs.closeSync(fd);
      }
    }
    syncDirectory(this.scratch);
    save(this.o, this.log);
    for (const [i, e] of this.log.entries.entries()) {
      if (!e.staged) continue;
      this.storage();
      const fd = fs.openSync(
        this.staged(i),
        fs.constants.O_WRONLY | noFollow | fs.constants.O_NONBLOCK,
      );
      try {
        const current = fs.fstatSync(fd, { bigint: true });
        if (
          !current.isFile() ||
          current.nlink !== 1n ||
          current.size !== 0n ||
          identity(current) !== e.staged
        )
          throw Error("暂存文件身份已变化 " + e.file);
        if (!sameData(source(this.o.working, e.file, fd), e.after))
          throw Error("暂存时工作副本已变化 " + e.file);
        fs.fchmodSync(fd, e.after.mode);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
    }
    syncDirectory(this.scratch);
    for (const p of this.log.parents) {
      const dir = this.target(p.file);
      if (p.id) directory(dir, p.id);
      else {
        fs.mkdirSync(dir);
        p.id = directory(dir);
        p.created = true;
        syncDirectory(path.dirname(dir));
        save(this.o, this.log);
      }
    }
    for (const entry of this.log.entries) this.checkTarget(entry, false);
    this.log.status = "applying";
    save(this.o, this.log);
  }
  apply() {
    for (const [i, e] of this.log.entries.entries()) {
      if (!changed(e)) continue;
      this.storage();
      this.checkCopies(e);
      const staged = inspect(this.staged(i));
      if (!sameData(staged, e.after) || staged?.id !== e.staged)
        throw Error("暂存内容已变化 " + e.file);
      this.checkTarget(e, false);
      const file = this.target(e.file);
      // Capture the exact path entry before publishing. A competing creator
      // wins the exclusive link, never gets overwritten by a replace-rename.
      if (e.before) {
        if (stat(this.original(i))) throw Error("原件暂存位置被占用 " + e.file);
        fs.renameSync(file, this.original(i));
        syncDirectory(this.scratch);
        const moved = inspect(this.original(i));
        if (moved?.id !== e.before.id || !sameData(moved, e.before))
          throw Error("移交期间原件已变化 " + e.file);
      }
      this.storage();
      fs.linkSync(this.staged(i), this.target(e.file));
      syncDirectory(path.dirname(file));
      this.checkTarget(e, true);
    }
    for (const [i, e] of this.log.entries.entries()) {
      this.checkCopies(e);
      this.checkTarget(e, true);
      if (e.before && changed(e)) {
        const old = inspect(this.original(i));
        if (old?.id !== e.before.id || !sameData(old, e.before))
          throw Error("合并期间原件被再次编辑 " + e.file);
      }
    }
    this.log.status = "merged";
    save(this.o, this.log);
  }
  private undo(i: number, e: Entry) {
    this.storage();
    const old = inspect(this.original(i), undefined, 2);
    const file = this.target(e.file);
    let live = inspect(file, undefined, 2);
    if (e.before && !old) {
      if (!live || live.id === e.staged) throw Error("缺少原件 " + e.file);
      // The original was never moved. Leave any concurrent editor alone.
      return;
    }
    if (old && old.id !== e.before?.id) {
      // Someone may have replaced the original just before capture.
      if (e.before && !live) fs.linkSync(this.original(i), this.target(e.file));
      throw Error("原件身份发生变化 " + e.file);
    }
    if (live && live.id === e.staged) {
      if (!sameData(live, e.after))
        throw Error("写回后文件又有改动，保留现场 " + e.file);
      // Capture first, then verify. Do not unlink a user's replacement if
      // the target changed between the identity check and the rename.
      const removed = this.removed(i);
      if (stat(removed)) throw Error("回滚暂存位置被占用 " + e.file);
      fs.renameSync(this.target(e.file), removed);
      syncDirectory(this.scratch);
      const moved = inspect(removed, undefined, 2);
      if (moved?.id !== e.staged || !sameData(moved, e.after)) {
        fs.linkSync(removed, this.target(e.file));
        throw Error("回滚期间文件已变化 " + e.file);
      }
      live = null;
    }
    if (old) {
      if (!live) fs.linkSync(this.original(i), this.target(e.file));
      else if (live.id !== old.id)
        throw Error("原路径已被其他文件占用，保留原件 " + e.file);
    }
    syncDirectory(path.dirname(file));
  }
  private cleanup() {
    const { log, o } = this;
    directory(o.root, log.rootId);
    // Remove the scratch directory last. Its absence means cleanup finished,
    // so a later replay cannot delete a user's newly recreated empty folder.
    if (!log.scratchId || !stat(this.scratch)) return;
    this.storage();
    for (const [i, e] of log.entries.entries()) {
      const old = inspect(this.original(i), undefined, 2);
      if (old) {
        if (
          old.id !== e.before?.id ||
          (log.status === "merged"
            ? !sameData(old, e.before)
            : inspect(this.target(e.file), undefined, 2)?.id !== old.id)
        )
          throw Error("原件发生变化，保留暂存文件 " + this.original(i));
        fs.unlinkSync(this.original(i));
      }
      // An editor can still write through a descriptor opened during publication.
      // Recheck both names, including after a crash between the two unlinks.
      for (const name of [this.removed(i), this.staged(i)]) {
        if (
          log.status === "rolledBack" &&
          log.incompleteStaging &&
          name === this.staged(i)
        ) {
          const current = regular(name);
          if (!current) continue;
          if (
            e.staged
              ? identity(current) !== e.staged
              : current.size !== 0n || !changed(e)
          )
            throw Error("暂存文件身份已变化 " + name);
        } else {
          const content = inspect(name, undefined, 2);
          if (!content) continue;
          if (content.id !== e.staged || !sameData(content, e.after))
            throw Error("暂存内容已变化，保留暂存文件 " + name);
        }
        fs.unlinkSync(name);
      }
    }
    if (log.status === "rolledBack") {
      for (const p of [...log.parents].reverse()) {
        if (!p.created) continue;
        const dir = path.join(o.root, p.file);
        if (!stat(dir)) continue;
        this.target(p.file);
        directory(dir, p.id!);
        // Another writer may have added a sibling. Never recursively remove it.
        if (fs.readdirSync(dir).length === 0) {
          fs.rmdirSync(dir);
          syncDirectory(path.dirname(dir));
        }
      }
    }
    this.storage();
    fs.rmdirSync(this.scratch);
    syncDirectory(o.root);
  }
  finish(replayed: boolean, error?: unknown): WorkspaceMergeResult {
    const { log, o } = this;
    const files = log.entries.filter(changed).map((e) => e.file);
    const result = (
      status: WorkspaceMergeResult["status"],
      reason?: string,
    ) => ({
      status,
      files: status === "merged" ? files : [],
      ...(reason && { reason }),
      ...(replayed && { replayed: true }),
    });
    try {
      if (replayed && regular(o.journal, 2)?.nlink === 2n) {
        // load() verified this alias of an interrupted exclusive claim.
        fs.unlinkSync(
          path.join(path.dirname(o.journal), ".merge-" + log.token),
        );
        syncDirectory(path.dirname(o.journal));
      }
      if (log.status === "conflict") return result("conflict", log.reason);
      if (log.status === "merged") {
        this.cleanup();
        if (replayed) {
          try {
            for (const e of log.entries) this.checkTarget(e, true);
          } catch (e) {
            return result(
              "conflict",
              "已合并的成果又有变化，不重复写入。" + failure(e),
            );
          }
        }
        return result("merged");
      }
      if (log.status !== "rolledBack") {
        const reason = error
          ? failure(error)
          : (log.reason ?? "上次合并中断，已检查现场。");
        const failures: string[] = [];
        if (log.status !== "preparing") {
          for (let i = log.entries.length - 1; i >= 0; i--) {
            const entry = log.entries[i];
            if (!changed(entry)) continue;
            try {
              this.undo(i, entry);
            } catch (e) {
              failures.push(failure(e));
            }
          }
        }
        const status = failures.length ? "recoveryRequired" : "rolledBack";
        const detail = [reason, ...failures.filter((f) => !reason.includes(f))]
          .join(" ")
          .slice(0, 3000);
        if (log.status !== status || log.reason !== detail) {
          // Only a rollback from preparation can own a partially written
          // staging file. No project path has pointed to that inode yet.
          if (log.status === "preparing") log.incompleteStaging = true;
          log.status = status;
          log.reason = detail;
          save(o, log);
        }
        if (failures.length) return result("recoveryRequired", log.reason);
      }
      this.cleanup();
      return result("rolledBack", log.reason);
    } catch (cause) {
      return result("recoveryRequired", failure(cause));
    }
  }
}

function run(
  input: WorkspaceMergeOptions,
  recoverOnly: boolean,
): WorkspaceMergeResult | null {
  let o: Options;
  try {
    o = options(input);
  } catch (cause) {
    return { status: "conflict", files: [], reason: failure(cause) };
  }
  try {
    const prior = load(o);
    if (prior) {
      if (
        (prior.status === "preparing" || prior.status === "applying") &&
        prior.pid !== process.pid
      ) {
        try {
          process.kill(prior.pid, 0);
          throw Error("另一进程正在合并，保留现场。");
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
        }
      }
      return new Merge(o, prior).finish(true);
    }
    if (recoverOnly) return null;
    const log: Journal = {
      version: 1,
      request: o.request,
      token: randomUUID(),
      pid: process.pid,
      createdAt: new Date().toISOString(),
      status: "preparing",
      rootId: directory(o.root),
      entries: [],
      parents: o.dirs.map((file) => ({ file, id: null })),
    };
    const operation = new Merge(o, log);
    try {
      operation.preflight();
    } catch (cause) {
      log.status = "conflict";
      log.reason = failure(cause);
      save(o, log, true);
      return { status: "conflict", files: [], reason: log.reason };
    }
    if (!log.entries.some(changed)) {
      log.status = "merged";
      save(o, log, true);
      return operation.finish(false);
    }
    save(o, log, true);
    try {
      operation.prepare();
      operation.apply();
    } catch (cause) {
      // A failed directory fsync can follow a successful journal replacement.
      // Only the durable snapshot determines which side of commit to recover.
      const recorded = load(o);
      if (!recorded || recorded.token !== log.token) throw cause;
      return new Merge(o, recorded).finish(false, cause);
    }
    return operation.finish(false);
  } catch (cause) {
    return { status: "recoveryRequired", files: [], reason: failure(cause) };
  }
}

export function mergeWorkspace(
  input: WorkspaceMergeOptions,
): WorkspaceMergeResult {
  return run(input, false)!;
}

/** Dependencies may consume only the exact bytes previously delivered. */
export function workspaceOutputsMatch(
  root: string,
  hashes: Record<string, { before: string | null; after: string }>,
): boolean {
  try {
    const files = Object.keys(hashes);
    assertOutputFiles(files);
    const project = anchor(root);
    return files.every((file) => {
      const current = source(project, file);
      return !!current && current.hash === hashes[file].after;
    });
  } catch {
    return false;
  }
}

/** Recovery never starts a merge, even if the caller crashed before journaling. */
export function recoverWorkspaceMerge(
  input: WorkspaceMergeOptions,
): WorkspaceMergeResult | null {
  return run(input, true);
}
