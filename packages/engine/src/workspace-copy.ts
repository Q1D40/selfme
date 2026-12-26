import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, mkdir, open, opendir, realpath, rm } from "node:fs/promises";
import path from "node:path";

/** Keep this receipt in the host, outside the working tree. The worker does
 * not get to declare its own baseline, scope or list of changes. */
export interface WorkspaceCopy {
  directory: string;
  working: string;
  base: string;
  outputFiles: string[];
  fingerprint: string;
  omitted: number;
}

const limits = {
  entries: 10000,
  files: 5000,
  bytes: 128 * 1024 * 1024,
  fileBytes: 16 * 1024 * 1024,
  milliseconds: 20000,
};
const skipped = new Set([
  "node_modules",
  "vendor",
  "dist",
  "build",
  "release",
  "coverage",
  "target",
  "pods",
  "__pycache__",
  "venv",
  "id_rsa",
  "id_ed25519",
  "id_dsa",
  "id_ecdsa",
  "credentials.json",
  "secrets.json",
]);
// Conservative comparison only. Lowercase alone misses contextual forms,
// while uppercase alone misses some uppercase/lowercase expansion pairs.
export function workspacePathKey(name: string) {
  return name.normalize("NFKC").toLowerCase().toUpperCase().normalize("NFKC");
}

// Split real paths before folding. A literal directory name may normalize to
// ".." or a separator, but it must never become path syntax during comparison.
export function workspaceContains(root: string, directory: string) {
  const parent = path.resolve(root).split(path.sep);
  const child = path.resolve(directory).split(path.sep);
  if (parent.at(-1) === "") parent.pop();
  return parent.every(
    (part, i) =>
      i < child.length && workspacePathKey(part) === workspacePathKey(child[i]),
  );
}

function allowedName(name: string) {
  const n = workspacePathKey(name).toLowerCase();
  return (
    n &&
    n.trim() === n &&
    !n.startsWith(".") &&
    !n.endsWith(".") &&
    !/[\\/:*?"<>|\u0000-\u001f\ufffd]/u.test(n) &&
    !/^(?:con|prn|aux|nul|com\d|lpt\d|conin\$|conout\$)\s*(?:\.|$)/.test(n) &&
    !/\.(?:pem|key|ppk|pfx|p12|keystore|jks|kdbx|sqlite3?|db)(?:-wal|-shm)?$/.test(
      n,
    ) &&
    !skipped.has(n)
  );
}

/** Check ancestors too. Two otherwise different outputs cannot alias, or
 * require the same entry to be both a directory and a file. */
function outputPaths(files: readonly string[]) {
  if (!Array.isArray(files) || !files.length || files.length > 64)
    throw Error("独立工作区需要 1 到 64 个预期成果文件。");
  const paths = new Map<string, { name: string; directory: boolean }>();
  for (const file of files) {
    const parts =
      typeof file === "string" && file.length <= 500 && file.isWellFormed()
        ? file.split("/")
        : [];
    if (!parts.length || parts.length > 32 || !parts.every(allowedName))
      throw Error(
        "成果必须是项目内的普通相对文件路径，不能包含隐藏或受保护目录。",
      );
    for (let i = 0; i < parts.length; i++) {
      const name = parts.slice(0, i + 1).join("/"),
        directory = i < parts.length - 1;
      const key = workspacePathKey(name);
      const prior = paths.get(key);
      if (prior && (!directory || !prior.directory || prior.name !== name))
        throw Error("成果路径重复、大小写或层级冲突。");
      paths.set(key, { name, directory });
    }
  }
  return paths;
}

export function assertOutputFiles(files: readonly string[]): void {
  outputPaths(files);
}

const sha = (data: Buffer | string) =>
  createHash("sha256").update(data).digest("hex");
const inspect = (filename: string) => lstat(filename, { bigint: true });
const privateDirectory = (s: BigIntStats) =>
  s.isDirectory() &&
  (process.platform === "win32" || (s.mode & 0o777n) === 0o700n);
const sameEntry = (a: BigIntStats, b: BigIntStats) =>
  a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;
const same = (a: BigIntStats, b: BigIntStats) =>
  sameEntry(a, b) &&
  a.nlink === b.nlink &&
  a.ctimeNs === b.ctimeNs &&
  a.mtimeNs === b.mtimeNs &&
  a.size === b.size &&
  a.mode === b.mode;

// Bound reads even if a file grows. Never copy or hash a link, FIFO or
// content whose identity changed between selection and opening.
async function readFile(filename: string, expected: BigIntStats) {
  const handle = await open(
    filename,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    if (
      !same(expected, await handle.stat({ bigint: true })) ||
      (await realpath(filename)) !== filename
    )
      throw Error("工作区文件的路径或身份已变化。");
    const bytes = Buffer.alloc(Number(expected.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(
        bytes,
        offset,
        bytes.length - offset,
        offset,
      );
      if (!bytesRead) throw Error("读取期间工作区文件已变化。");
      offset += bytesRead;
    }
    if (
      !same(expected, await inspect(filename)) ||
      !same(expected, await handle.stat({ bigint: true }))
    )
      throw Error("读取期间工作区文件已变化。");
    return bytes;
  } finally {
    await handle.close();
  }
}

async function writeCopy(filename: string, bytes: Buffer, mode: number) {
  const handle = await open(filename, "wx", 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.chmod(mode);
  } finally {
    await handle.close();
  }
}

type Tree = Map<string, { mode: number; hash: string | null }>;
type Targets = ReturnType<typeof outputPaths>;
type Scan =
  | { kind: "source"; working: string; base: string }
  | { kind: "working" | "base" | "dependencies" };

/** Walk the selected root only. During preparation skip private and generated
 * material. During verification nothing in the copy can silently be skipped. */
async function scan(root: string, targets: Targets, task: Scan) {
  const tree: Tree = new Map();
  const origin = await inspect(root);
  if (
    (task.kind === "working" || task.kind === "base") &&
    !privateDirectory(origin)
  )
    throw Error("独立工作区目录的权限已变化。");
  const deadline = performance.now() + limits.milliseconds;
  let entries = 0,
    files = 0,
    total = 0,
    omitted = 0;
  async function visit(directory: string, relative: string) {
    const before = await inspect(directory);
    if (
      !before.isDirectory() ||
      before.dev !== origin.dev ||
      (await realpath(directory)) !== directory
    )
      throw Error("独立工作区目录无效或已被替换。");
    for await (const entry of await opendir(directory)) {
      if (++entries > limits.entries || performance.now() > deadline)
        throw Error("项目条目过多或复制核验超时，请缩小独立工作区的范围。");
      const name = relative ? relative + "/" + entry.name : entry.name;
      const file = path.join(directory, entry.name),
        target = targets.get(workspacePathKey(name));
      if (target && target.name !== name)
        throw Error("预期成果与已有路径的大小写或规范形式冲突。");
      // The merger rechecks these against the original base under its own
      // write lock. Avoid treating a target edit as an input dependency.
      if (task.kind === "dependencies" && target && !target.directory) continue;
      const eligible =
        name.length <= 500 &&
        name.split("/").length <= 32 &&
        allowedName(entry.name);
      const stat = eligible ? await inspect(file) : undefined;
      if (
        !stat ||
        stat.dev !== origin.dev ||
        (!stat.isDirectory() &&
          (!stat.isFile() ||
            stat.nlink !== 1n ||
            (stat.mode & 0o7000n) !== 0n ||
            stat.size > limits.fileBytes))
      ) {
        if (task.kind === "working" || task.kind === "base" || target)
          throw Error("工作区包含不允许的路径、链接、特殊或超限文件。");
        omitted++;
        continue;
      }
      if (
        (target && target.directory !== stat.isDirectory()) ||
        (!target && task.kind === "base")
      )
        throw Error("工作区基线或预期成果的目录结构不符。");
      if (stat.isDirectory()) {
        const dest =
          task.kind === "source" ? path.join(task.working, name) : null;
        if (dest) await mkdir(dest, { mode: 0o700 });
        // Empty ancestor directories in base distinguish parents that already
        // existed from those a worker had to create for a new output.
        if (task.kind === "source" && target)
          await mkdir(path.join(task.base, name), { mode: 0o700 });
        if (task.kind === "base" && !privateDirectory(stat))
          throw Error("基线目录的权限已变化。");
        tree.set(name, {
          mode: Number((dest ? await inspect(dest) : stat).mode & 0o777n),
          hash: null,
        });
        await visit(file, name);
        continue;
      }
      total += Number(stat.size);
      if (++files > limits.files || total > limits.bytes)
        throw Error("独立工作区超过文件数量或总体积限制。");
      const bytes = await readFile(file, stat),
        mode = Number(stat.mode & 0o777n);
      if (task.kind === "source") {
        await writeCopy(path.join(task.working, name), bytes, mode);
        if (target) await writeCopy(path.join(task.base, name), bytes, mode);
      }
      tree.set(name, { mode, hash: sha(bytes) });
    }
    if (!same(before, await inspect(directory)))
      throw Error("复制或核验期间目录已变化，请重新核对。");
  }
  await visit(root, "");
  return { tree, omitted };
}

function fingerprint(
  directory: string,
  files: readonly string[],
  base: Tree,
  working: Tree,
) {
  const outputs = new Set(files);
  const paths = outputPaths(files);
  return sha(
    JSON.stringify([
      directory,
      files.map((file) => [file, base.get(file) ?? null]),
      [...working.keys()]
        .filter(
          (file) =>
            !outputs.has(file) &&
            (!paths.get(workspacePathKey(file))?.directory || base.has(file)),
        )
        .sort()
        .map((file) => [file, working.get(file)]),
    ]),
  );
}

/** The private parent exists already. Create a new, exclusive child and
 * never reuse a failed attempt or place the copy inside the user's project. */
export async function prepareWorkspaceCopy(
  project: string,
  directory: string,
  outputFiles: readonly string[],
): Promise<WorkspaceCopy> {
  const targets = outputPaths(outputFiles),
    files = [...outputFiles];
  if (
    !path.isAbsolute(project) ||
    !path.isAbsolute(directory) ||
    path.resolve(directory) !== directory
  )
    throw Error("独立工作区需要完整的项目及任务目录。");
  if (!(await inspect(project)).isDirectory())
    throw Error("必须选择实际项目目录。");
  const root = await realpath(project);
  directory = path.join(
    await realpath(path.dirname(directory)),
    path.basename(directory),
  );
  if (workspaceContains(root, directory))
    throw Error("独立工作区不能位于项目内。");
  const working = path.join(directory, "working"),
    base = path.join(directory, "base");
  await mkdir(directory, { mode: 0o700 });
  const owner = await inspect(directory);
  try {
    if (!privateDirectory(owner) || (await realpath(directory)) !== directory)
      throw Error("无法确定独立工作区的专用目录。");
    await mkdir(working, { mode: 0o700 });
    await mkdir(base, { mode: 0o700 });
    const { tree, omitted } = await scan(root, targets, {
      kind: "source",
      working,
      base,
    });
    for (const file of files) {
      if (tree.has(file)) continue;
      const existing = await inspect(path.join(root, file)).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return null;
        },
      );
      if (existing) throw Error("预期成果在项目中已存在，无法取得可靠基线。");
    }
    const prepared = await inspect(directory);
    if (
      !sameEntry(owner, prepared) ||
      !privateDirectory(prepared) ||
      (await realpath(directory)) !== directory
    )
      throw Error("复制期间任务目录已发生变化。");
    return {
      directory,
      base,
      working,
      outputFiles: files,
      omitted,
      fingerprint: fingerprint(directory, files, tree, tree),
    };
  } catch (error) {
    // Never recursively remove a parent or a replacement at the same path.
    const current = await inspect(directory).catch(() => null);
    if (
      current &&
      current.isDirectory() &&
      sameEntry(owner, current) &&
      (await realpath(directory).catch(() => null)) === directory
    )
      await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

/** Other workers may have published since the copy was made. Exempt only
 * their exact recorded bytes, never a whole directory or an unverified path. */
async function checkDependencies(
  project: string,
  peers: Record<string, string>,
  targets: Targets,
  snapshot: Tree,
) {
  if (!path.isAbsolute(project) || !(await inspect(project)).isDirectory())
    throw Error("独立工作区的原项目目录无效。");
  const { tree } = await scan(await realpath(project), targets, {
    kind: "dependencies",
  });
  const allowed = new Set<string>();
  for (const [file, hash] of Object.entries(peers)) {
    const paths = outputPaths([file]);
    if (
      targets.has(workspacePathKey(file)) ||
      !hash ||
      tree.get(file)?.hash !== hash
    )
      throw Error("并行任务的合并结果已发生变化，请重新核对。");
    allowed.add(file);
    for (const parent of paths.values()) {
      if (
        parent.directory &&
        !snapshot.has(parent.name) &&
        tree.get(parent.name)?.hash === null
      )
        allowed.add(parent.name);
    }
  }
  for (const name of new Set([...snapshot.keys(), ...tree.keys()])) {
    if (targets.has(workspacePathKey(name)) || allowed.has(name)) continue;
    const before = snapshot.get(name),
      after = tree.get(name);
    if (
      !before ||
      !after ||
      before.hash !== after.hash ||
      (before.hash !== null && before.mode !== after.mode)
    )
      throw Error("独立工作区依赖的项目文件已变化，请重新核对。");
  }
}

/** Recreate the sealed baseline from the untouched base and all non-output
 * working entries. The merger must recheck both digests before publishing. */
export async function verifyWorkspaceCopy(
  copy: WorkspaceCopy,
  dependencies?: { project: string; concurrentOutputs: Record<string, string> },
): Promise<Record<string, { before: string | null; after: string }>> {
  const { directory, base, working, outputFiles, fingerprint: expected } = copy;
  const targets = outputPaths(outputFiles),
    files = [...outputFiles];
  if (
    !path.isAbsolute(directory) ||
    base !== path.join(directory, "base") ||
    working !== path.join(directory, "working") ||
    !privateDirectory(await inspect(directory)) ||
    (await realpath(directory)) !== directory
  )
    throw Error("独立工作区路径已变化。");
  const prior = (await scan(base, targets, { kind: "base" })).tree;
  const current = (await scan(working, targets, { kind: "working" })).tree;
  if (fingerprint(directory, files, prior, current) !== expected)
    throw Error("基线或预期成果以外的文件已变化，不能合并。");
  if (dependencies)
    await checkDependencies(
      dependencies.project,
      dependencies.concurrentOutputs,
      targets,
      current,
    );
  return Object.fromEntries(
    files.map((file) => {
      const after = current.get(file)?.hash;
      if (!after) throw Error("缺少预期成果，不能交付删除操作。");
      return [file, { before: prior.get(file)?.hash ?? null, after }];
    }),
  );
}
