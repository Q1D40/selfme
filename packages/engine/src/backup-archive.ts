import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import {
  mkdir,
  open,
  readdir,
  rename,
  rm,
  stat,
  statfs,
} from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip, createGunzip } from "node:zlib";
import { z } from "zod";

export const backupDatabase = "selfme.sqlite";
export const backupUIFile = "backup-ui.json";
export const backupPreferences = "preferences.json";
export const backupTrees = [
  "attachments",
  "conversation-workspaces",
  "capability-packages",
] as const;
export const backupMembers = [
  backupDatabase,
  backupPreferences,
  backupUIFile,
  ...backupTrees,
] as const;

const magic = Buffer.from("SELFME BACKUP 1\n");
const headerLimit = 32 * 1024 * 1024;
const corrupt = "无法读取这份 SelfMe 备份，文件可能已损坏。";
const entrySchema = z.union([
  z
    .object({
      name: z.string().min(1).max(16000),
      kind: z.literal("directory"),
    })
    .strict(),
  z
    .object({
      name: z.string().min(1).max(16000),
      kind: z.literal("file"),
      size: z.int().nonnegative(),
      hash: z.string().regex(/^[a-f0-9]{64}$/),
      executable: z.boolean(),
    })
    .strict(),
]);
type Entry = z.infer<typeof entrySchema>;
const headerSchema = z
  .object({
    createdAt: z.iso.datetime(),
    sourcePlatform: z.enum(["darwin", "win32", "linux"]),
    sourceRoots: z.array(z.string().min(1).max(16000)).min(1).max(4),
    skippedLinks: z.int().nonnegative(),
    entries: z.array(entrySchema),
  })
  .strict();
export type BackupHeader = z.infer<typeof headerSchema>;

function entryPath(root: string, name: string, kind: Entry["kind"]) {
  const segments = name.split("/");
  const [first] = segments;
  if (
    segments.some(
      (part) =>
        !part ||
        part === "." ||
        part === ".." ||
        /[\\\u0000-\u001f\u007f]/.test(part),
    ) ||
    !(backupMembers as readonly string[]).includes(first) ||
    (!(backupTrees as readonly string[]).includes(first) &&
      (segments.length !== 1 || kind !== "file")) ||
    ((backupTrees as readonly string[]).includes(first) &&
      segments.length === 1 &&
      kind !== "directory")
  )
    throw new Error(corrupt);
  if (
    process.platform === "win32" &&
    segments.some((part) =>
      /[<>:"|?*]|[. ]$|^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(
        part,
      ),
    )
  )
    throw new Error("备份包含当前系统不支持的文件名。");
  return path.join(root, ...segments);
}

async function archiveEntries(root: string, parent = ""): Promise<Entry[]> {
  const entries: Entry[] = [];
  const children = await readdir(path.join(root, parent), {
    withFileTypes: true,
  });
  for (const child of children.sort((a, b) => a.name.localeCompare(b.name))) {
    const name = parent ? `${parent}/${child.name}` : child.name;
    if (child.isDirectory()) {
      entryPath(root, name, "directory");
      entries.push(
        { name, kind: "directory" },
        ...(await archiveEntries(root, name)),
      );
    } else if (child.isFile()) {
      const file = entryPath(root, name, "file");
      const hash = createHash("sha256");
      for await (const bytes of createReadStream(file)) hash.update(bytes);
      const info = await stat(file);
      entries.push({
        name,
        kind: "file",
        size: info.size,
        hash: hash.digest("hex"),
        executable: !!(info.mode & 0o100),
      });
    }
  }
  return entries;
}

export async function writeBackupArchive(
  source: string,
  output: string,
  details: Omit<BackupHeader, "entries">,
) {
  const entries = await archiveEntries(source);
  const manifest = Buffer.from(JSON.stringify({ ...details, entries }));
  if (manifest.length > headerLimit)
    throw new Error("备份中的文件太多，无法生成文件清单。");
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32LE(manifest.length);
  const temporary = path.join(
    path.dirname(output),
    `.selfme-${randomUUID()}.partial`,
  );
  const handle = await open(temporary, "wx", 0o600);
  async function* payload() {
    for (const entry of entries) {
      if (entry.kind === "file")
        yield* createReadStream(entryPath(source, entry.name, entry.kind));
    }
  }
  try {
    try {
      await handle.writeFile(Buffer.concat([magic, prefix, manifest]));
    } finally {
      await handle.close();
    }
    await pipeline(
      Readable.from(payload()),
      createGzip({ level: 3 }),
      createWriteStream(temporary, { flags: "a" }),
    );
    await rename(temporary, output);
    return entries;
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function extractBackupArchive(
  input: string,
  root: string,
): Promise<BackupHeader> {
  const file = await open(input, "r");
  try {
    if (!(await file.stat()).isFile()) throw new Error(corrupt);
    const prefix = Buffer.alloc(magic.length + 4);
    if (
      (await file.read(prefix, 0, prefix.length, 0)).bytesRead !==
        prefix.length ||
      !prefix.subarray(0, magic.length).equals(magic)
    )
      throw new Error(corrupt);
    const size = prefix.readUInt32LE(magic.length);
    if (!size || size > headerLimit) throw new Error(corrupt);
    const bytes = Buffer.alloc(size);
    if ((await file.read(bytes, 0, size, prefix.length)).bytesRead !== size)
      throw new Error(corrupt);
    const header = headerSchema.parse(JSON.parse(bytes.toString("utf8")));
    const seen = new Set<string>();
    let total = 0;
    for (const entry of header.entries) {
      entryPath(root, entry.name, entry.kind);
      if (seen.has(entry.name)) throw new Error(corrupt);
      seen.add(entry.name);
      if (entry.kind === "file") total += entry.size;
    }
    if (
      !Number.isSafeInteger(total) ||
      !seen.has(backupDatabase) ||
      !seen.has(backupUIFile)
    )
      throw new Error(corrupt);
    const disk = await statfs(root);
    if (total > disk.bavail * disk.bsize)
      throw new Error("磁盘空间不足，无法检查这份备份。");

    const source = file.createReadStream({
      start: prefix.length + size,
      autoClose: false,
    });
    const inflated = createGunzip();
    const complete = pipeline(source, inflated);
    void complete.catch(() => {});
    const chunks = inflated[Symbol.asyncIterator]();
    let chunk: Uint8Array = Buffer.alloc(0);
    try {
      for (const entry of header.entries) {
        const destination = entryPath(root, entry.name, entry.kind);
        if (entry.kind === "directory") {
          await mkdir(destination, { mode: 0o700 });
          continue;
        }
        const hash = createHash("sha256");
        const out = await open(
          destination,
          "wx",
          entry.executable ? 0o700 : 0o600,
        );
        try {
          for (let remaining = entry.size; remaining > 0;) {
            if (!chunk.length) {
              const next = await chunks.next();
              if (next.done) throw new Error(corrupt);
              chunk = next.value;
            }
            const slice = chunk.subarray(0, remaining);
            await out.writeFile(slice);
            hash.update(slice);
            remaining -= slice.length;
            chunk = chunk.subarray(slice.length);
          }
        } finally {
          await out.close();
        }
        if (hash.digest("hex") !== entry.hash) throw new Error(corrupt);
      }
      if (chunk.length || !(await chunks.next()).done) throw new Error(corrupt);
      await complete;
    } finally {
      inflated.destroy();
      await complete.catch(() => {});
    }
    return header;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOSPC")
      throw new Error("磁盘空间不足，无法检查这份备份。");
    if (
      error instanceof Error &&
      (error.message.startsWith("磁盘空间不足") ||
        error.message.startsWith("备份包含当前系统"))
    )
      throw error;
    throw new Error(corrupt, { cause: error });
  } finally {
    await file.close();
  }
}
