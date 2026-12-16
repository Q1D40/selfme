import { z } from "zod";

const resourceId = z.string().min(1).max(500);
const resourcePath = z.string().min(1).max(16000);

export const resourceFileSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("attachment"), path: resourcePath }).strict(),
  z.object({ kind: z.literal("workbench-file"), path: resourcePath }).strict(),
  z.object({ kind: z.literal("skill-folder"), skillId: resourceId }).strict(),
  z.object({ kind: z.literal("plugin-folder"), pluginId: resourceId }).strict(),
  z
    .object({
      kind: z.literal("link"),
      projectId: resourceId,
      href: resourcePath,
      basePath: resourcePath.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("artifact"),
      runId: resourceId,
      artifactId: resourceId,
    })
    .strict(),
]);
export type ResourceFileSource = z.infer<typeof resourceFileSourceSchema>;

export const resourceFileActionSchema = z
  .object({
    source: resourceFileSourceSchema,
    action: z.enum(["open", "reveal", "save", "copy"]),
    expectedStamp: z.string().max(250).optional(),
  })
  .strict();
export type ResourceFileAction = z.infer<typeof resourceFileActionSchema>;

export interface LocalResourceFile {
  path: string;
  kind: "file" | "folder";
  canOpen: boolean;
  stamp: string;
}

export interface ArchiveEntryView {
  name: string;
  size: number;
  folder: boolean;
}

export function resourceFileStamp(info: {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}) {
  return `${info.dev}/${info.ino}/${info.size}/${info.mtimeMs}/${info.ctimeMs}`;
}

const formats = {
  png: ["image", "image/png"],
  jpg: ["image", "image/jpeg"],
  jpeg: ["image", "image/jpeg"],
  webp: ["image", "image/webp"],
  gif: ["image", "image/gif"],
  svg: ["image", "image/svg+xml"],
  avif: ["image", "image/avif"],
  bmp: ["image", "image/bmp"],
  ico: ["image", "image/x-icon"],
  mp3: ["audio", "audio/mpeg"],
  wav: ["audio", "audio/wav"],
  mp4: ["video", "video/mp4"],
  webm: ["video", "video/webm"],
  pdf: ["pdf", "application/pdf"],
  docx: [
    "word",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ],
} as const;

export type ResourceAssetFormat = (typeof formats)[keyof typeof formats][0];

export function resourceExtension(path: string): string {
  return (
    path
      .split(/[\\/]/)
      .at(-1)
      ?.match(/\.([a-z0-9]+)$/i)?.[1]
      ?.toLowerCase() ?? ""
  );
}

export function resourceAssetFormat(path: string) {
  const extension = resourceExtension(path);
  return Object.hasOwn(formats, extension)
    ? formats[extension as keyof typeof formats]
    : undefined;
}

/** Binary resources are passed to the CLI as files and have a dedicated preview. */
export function resourceBinaryMime(path: string) {
  return resourceExtension(path) === "zip"
    ? "application/zip"
    : resourceAssetFormat(path)?.[1];
}

const systemDocuments = new Set([
  "txt",
  "log",
  "md",
  "markdown",
  "csv",
  "tsv",
  "rtf",
  "json",
  "jsonl",
  "ndjson",
  "yaml",
  "yml",
  "xml",
  "toml",
  "ini",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "odt",
  "ods",
  "odp",
  "html",
  "htm",
  "heic",
  "tif",
  "tiff",
  "psd",
  "aac",
  "m4a",
  "flac",
  "ogg",
  "mov",
  "mkv",
]);
const packageDirectories = new Set([
  "app",
  "bundle",
  "framework",
  "plugin",
  "pkg",
  "workflow",
  "xpc",
  "appex",
]);
const opaqueFiles = new Set([
  "exe",
  "msi",
  "msp",
  "com",
  "dll",
  "dmg",
  "pkg",
  "deb",
  "rpm",
  "apk",
  "ipa",
  "lnk",
  "url",
  "webloc",
  "desktop",
  "rar",
  "7z",
  "tar",
  "gz",
  "xz",
  "bz2",
]);

export function isOpaqueResourceFile(path: string) {
  return opaqueFiles.has(resourceExtension(path));
}

export function canOpenLocalResource(path: string, kind: "file" | "folder") {
  const extension = resourceExtension(path);
  if (kind === "folder") return !packageDirectories.has(extension);
  return !!resourceAssetFormat(path) || systemDocuments.has(extension);
}
