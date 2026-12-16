export type ComposerAttachmentKind = "file" | "folder";

export type ComposerAttachmentResource = {
  path: string;
  thumbnail?: string;
};

// Pathless clipboard data needs a local copy. Files already on disk are only referenced.
export const maxClipboardFileBytes = 32 * 1024 * 1024;
export const clipboardFileTooLarge =
  "这份粘贴内容超过 32 MB，请先保存为文件，再添加附件。";
export function asFolderPath(path: string): string {
  if (/[\\/]$/.test(path)) return path;
  return path + (/^(?:[A-Za-z]:\\|\\\\)/.test(path) ? "\\" : "/");
}
export const thumbnailImageName = (name: string) =>
  /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(name);

export const attachmentNeedsSelection = "请重新选择这份附件以查看内容。";
export const attachmentUnavailable = "附件已移动或无法读取，请重新添加。";
