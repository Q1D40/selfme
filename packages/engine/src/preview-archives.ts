import { fromBufferPromise, openPromise } from "yauzl";
import type { ArchiveEntryView } from "../../contracts/src/resource-preview.ts";

const archivePreviewLimit = 4000;
export const wordPreviewFileLimit = 24 * 1024 * 1024;
const wordExpandedLimit = 64 * 1024 * 1024;
const wordPartLimit = 16 * 1024 * 1024;

function openArchive(source: string | Buffer) {
  const options = { autoClose: false };
  return typeof source === "string"
    ? openPromise(source, options)
    : fromBufferPromise(source, options);
}

export async function zipContents(source: string | Buffer) {
  const archive = await openArchive(source);
  try {
    const entries: ArchiveEntryView[] = [];
    for await (const entry of archive.eachEntry()) {
      const folder = entry.fileName.endsWith("/");
      entries.push({
        name: entry.fileName.slice(0, 1024),
        size: entry.uncompressedSize,
        folder,
      });
      if (entries.length >= archivePreviewLimit) break;
    }
    return { entries, entryCount: archive.entryCount };
  } finally {
    archive.close();
  }
}

export async function verifyWordPackage(source: string | Buffer, size: number) {
  if (size > wordPreviewFileLimit)
    throw new Error("此 Word 文件较大，请用系统应用打开。");
  const archive = await openArchive(source);
  try {
    if (archive.entryCount > archivePreviewLimit)
      throw new Error("此 Word 文件包含过多部件，请用系统应用打开。");
    let total = 0;
    let document = false;
    for await (const entry of archive.eachEntry()) {
      if (entry.fileName === "word/document.xml") document = true;
      total += entry.uncompressedSize;
      if (
        entry.isEncrypted() ||
        entry.uncompressedSize > wordPartLimit ||
        total > wordExpandedLimit
      )
        throw new Error("此 Word 文件的内容超出预览范围，请用系统应用打开。");
    }
    if (!document) throw new Error("无法读取此 Word 文档。");
  } finally {
    archive.close();
  }
}
