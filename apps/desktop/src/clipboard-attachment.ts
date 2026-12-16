import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  asFolderPath,
  clipboardFileTooLarge,
  maxClipboardFileBytes,
} from "../../../packages/contracts/src/composer-attachments.ts";

/** Clipboard entries may lack the directory flag even when the OS supplied a folder. */
export async function localAttachmentPath(selected: unknown): Promise<string> {
  if (typeof selected === "string" && path.isAbsolute(selected)) {
    const info = await stat(selected).catch(() => null);
    if (info?.isDirectory()) return asFolderPath(selected);
    if (info?.isFile()) return selected;
  }
  throw new Error("无法读取这份附件。");
}

function attachmentName(name: unknown): string {
  if (typeof name !== "string") return "attachment";
  const leaf =
    name
      .split(/[\\/]/)
      .pop()
      ?.replace(/[\u0000-\u001f<>:"|?*]/g, "")
      .trim() ?? "";
  const clean = leaf.replace(/[. ]+$/, "");
  const suffix = path.extname(clean);
  const extension = /^\.[\p{L}\d]{1,12}$/u.test(suffix) ? suffix : "";
  const stem = extension ? clean.slice(0, -extension.length) : clean;
  const safe =
    Array.from(stem)
      .slice(0, 60 - Array.from(extension).length)
      .join("") + extension;
  if (!safe || /^\.+$/.test(safe)) return "attachment";
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(safe)
    ? "_" + safe
    : safe;
}

/** Publish clipboard-only files atomically. Retries and repeated pastes may share a copy. */
export async function saveClipboardAttachment(
  root: string,
  name: unknown,
  bytes: unknown,
): Promise<string> {
  if (!(bytes instanceof Uint8Array)) throw new Error("无法读取这份附件。");
  if (bytes.byteLength > maxClipboardFileBytes)
    throw new Error(clipboardFileTooLarge);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const directory = path.join(root, "attachments", digest);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const target = path.join(directory, attachmentName(name));
  const temporary = path.join(directory, ".paste-" + randomUUID());
  try {
    await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
    try {
      await link(temporary, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    return target;
  } finally {
    await rm(temporary, { force: true });
  }
}
