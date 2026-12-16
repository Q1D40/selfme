import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  creationAssetLimit,
  creationFileInputs,
  portableCreationPath,
} from "../../contracts/src/creation-drafts.ts";
import {
  WORKBENCH_LIMITS,
  type WorkbenchSampleMaterial,
} from "../../contracts/src/workbenches.ts";
import { verifyWordPackage, zipContents } from "./preview-archives.ts";
import { workflowFile, workflowPath } from "./workflow-evidence.ts";

export const proposedSampleFiles = creationFileInputs(
  WORKBENCH_LIMITS.sampleMaterials,
);
export const preparedSampleFilesGuide = [
  "For a new workbench, include a representative trial unless the user wants none. A reader must be able to send exampleTask alone with its included files, in an empty chat. Do not rely on chat history, the materials field or materials the reader must supply.",
  "For a text task, put realistic fictitious source text in a separate paragraph of exampleTask. For public web tasks, include the actual public URL when needed. A creative brief may be self-contained. Do not embed personal data or secrets.",
  'For file-based input add workbench.sampleFiles, e.g. [{"path":"tickets.csv","text":"id,status\\nA1,open\\nA2,closed"}]. Use a single filename. Text formats: txt, csv, tsv, json, md. For a real file created during this task, use fromFile instead of text (relative working path; also PDF, PNG, JPEG, WebP, DOCX, XLSX or PPTX, up to 8 MB total).',
  "Existing sampleMaterials are retained by default. Never invent paths. To replace files deliberately, return only the retained sampleMaterials and add new sampleFiles. Check returned materials and ui.trial before offering the sample. If incomplete, fix it and retry.",
].join(" ");
export type PreparedSample = {
  material: Extract<WorkbenchSampleMaterial, { kind: "file" }>;
  bytes: Buffer;
};
const invalid = "请提供可读取的示例文件，文件内容需要与格式相符。";
const textFormats = new Set([".txt", ".csv", ".tsv", ".md", ".json"]);
const binaryFormats = new Set([
  ".docx",
  ".xlsx",
  ".pptx",
  ".pdf",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
]);

async function checkContents(bytes: Buffer, ext: string) {
  if (textFormats.has(ext)) {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (!text.trim() || text.includes("\0")) throw Error(invalid);
    if (ext === ".json") JSON.parse(text);
    return;
  }
  if (ext === ".docx") return verifyWordPackage(bytes, bytes.length);
  if (ext === ".xlsx" || ext === ".pptx") {
    const { entries } = await zipContents(bytes);
    const main = ext === ".xlsx" ? "xl/workbook.xml" : "ppt/presentation.xml";
    if (
      entries.some(({ name }) => name === main) &&
      entries.some(({ name }) => name === "[Content_Types].xml")
    )
      return;
  }
  if (
    ext === ".pdf" &&
    bytes.subarray(0, 5).toString() === "%PDF-" &&
    bytes.includes("%%EOF")
  )
    return;
  if (
    ext === ".png" &&
    bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" &&
    bytes.includes("IEND")
  )
    return;
  if (
    (ext === ".jpg" || ext === ".jpeg") &&
    bytes[0] === 255 &&
    bytes[1] === 216 &&
    bytes[2] === 255 &&
    bytes.length > 4
  )
    return;
  if (
    ext === ".webp" &&
    bytes.subarray(0, 4).toString() === "RIFF" &&
    bytes.subarray(8, 12).toString() === "WEBP"
  )
    return;
  throw Error(invalid);
}

// Staging may supply synthetic text or a document created for this task. Never
// interpret a model-supplied path as a picker grant, or follow a link to a personal file.
export async function prepareSamples(
  files: z.infer<typeof proposedSampleFiles>,
  root: string | null,
  cwd: string,
  createdAt: string,
) {
  if (!root) throw Error("本机能力目录暂不可用。");
  const prepared: PreparedSample[] = [];
  let remaining = creationAssetLimit;
  for (const { path: label, text, fromFile } of files) {
    const ext = path.extname(label).toLowerCase();
    if (
      label.includes("/") ||
      Buffer.byteLength(label) > 240 ||
      (fromFile && text !== undefined) ||
      !(textFormats.has(ext) || (fromFile && binaryFormats.has(ext)))
    )
      throw Error("请为示例提供单个文件名和对应的文本或文档。");
    let bytes: Buffer;
    if (fromFile) {
      const scopeError =
        "只能使用本次任务在工作目录中新建的示例文件。已有文件请在编辑器中选择。";
      if (
        !portableCreationPath(fromFile) ||
        path.extname(fromFile).toLowerCase() !== ext
      )
        throw Error(scopeError);
      const { resolved, relative } = await workflowPath(cwd, fromFile);
      const info = await lstat(resolved);
      if (
        relative !== fromFile ||
        !info.isFile() ||
        info.nlink !== 1 ||
        !(info.birthtimeMs >= Date.parse(createdAt)) ||
        info.size > remaining
      )
        throw Error(scopeError);
      const captured = await workflowFile(cwd, relative, creationAssetLimit);
      if (captured.executable) throw Error(scopeError);
      bytes = captured.data;
    } else bytes = Buffer.from(text!);
    remaining -= bytes.length;
    if (remaining < 0) throw Error("草稿文件太多或超过 8 MB，请精简后重试。");
    try {
      await checkContents(bytes, ext);
    } catch {
      throw Error(invalid);
    }
    const key = createHash("sha256")
      .update(label)
      .update("\0")
      .update(bytes)
      .digest("hex");
    const target = path.join(
      realpathSync(root),
      "attachments",
      "workbench-samples",
      key,
      label,
    );
    prepared.push({ material: { kind: "file", path: target, label }, bytes });
  }
  return prepared;
}

// Publish only alongside an accepted draft. Identical retries reuse the same
// file. A changed example gets a different path so existing copies stay intact.
export function withSampleFiles<T>(
  samples: PreparedSample[],
  save: () => T,
): T {
  const created: string[] = [];
  try {
    for (const { material, bytes } of samples) {
      const folder = path.dirname(material.path);
      const parent = path.dirname(folder);
      for (const directory of [path.dirname(parent), parent, folder]) {
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        if (realpathSync(directory) !== directory) throw Error(invalid);
      }
      try {
        writeFileSync(material.path, bytes, { flag: "wx", mode: 0o600 });
        created.push(material.path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const info = lstatSync(material.path);
        if (
          !info.isFile() ||
          info.nlink !== 1 ||
          info.size !== bytes.length ||
          !readFileSync(material.path).equals(bytes)
        )
          throw Error(invalid);
      }
    }
    return save();
  } catch (error) {
    for (const file of created) unlinkSync(file);
    throw error;
  }
}
