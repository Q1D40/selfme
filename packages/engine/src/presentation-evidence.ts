import { constants } from "node:fs";
import {
  access,
  copyFile,
  lstat,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  presentationDeliverySchema,
  type PresentationReceipt,
} from "../../contracts/src/presentation-workflow.ts";
import type { WorkflowRecord } from "../../contracts/src/workbench-workflow.ts";
import { localCliEnvironment } from "./acp/environment.ts";
import { execLocalCli } from "./cli-process.ts";
import {
  wordBody,
  workflowFile,
  workflowFingerprint,
} from "./workflow-evidence.ts";

const scriptDirectory = "plugins/documents/scripts";
export function presentationFormat(capabilityRoot?: string) {
  return {
    schema: z.toJSONSchema(presentationDeliverySchema, { target: "draft-7" }),
    handoff:
      "Write the manifest in the project and pass just its path in files when recording the presentation-delivery stage. Use a plain .pptx with native text, speaker notes for a talk, and a chart with embedded Excel data if the brief calls for an editable chart. Register the usable files with selfme_present (kind: file).",
    checks:
      "For textEdit use visible, unique existing text (such as '52,400 元') in an editable text object or table cell, and a different value to try on a temporary copy. When a chart is part of the deliverable, select a chart, series and one or more actual points. All slide, series, chart and point numbers start at 1. Chart checks use the stored values, not formatted labels. The check edits and reopens a copy. Keep the original file and reviewed content corresponding to the source data.",
    preview:
      "Set previewPdf to a new PDF filename in an existing project folder to export the verified viewing copy. SelfMe renders it using installed tools and keeps existing files intact. If the named PDF already exists it must match the deck's rendered pages; use a new name for a revised deck. Read the resulting PDF or use the bundled renderer to inspect its pages for legibility, clipping, overlap and chart labels. Record visual findings separately. Use local source locations to make claims traceable. A supplied excerpt must occur in the source text, CSV or DOCX.",
    ...(capabilityRoot && {
      renderer: path.join(
        capabilityRoot,
        scriptDirectory,
        "render_document.py",
      ),
    }),
  };
}

const resultSchema = z.object({
  rendered: z.number().int().min(0).max(120),
  slides: z
    .array(
      z.object({
        number: z.number().int().min(1).max(120),
        title: z.string(),
        notes: z.string(),
      }),
    )
    .min(1)
    .max(120),
  blocked: z.literal("renderer").optional(),
});

const issues: Record<string, [string, string]> = {
  package: [
    "无法读回这份 PPTX 的页面、备注或图表关系。",
    "Could not read the slides, notes or chart relationships in this PPTX.",
  ],
  active: [
    "逐页核验需要可独立打开的源稿。请另存静态副本，嵌入图表数据和依赖素材。",
    "Use a self-contained viewing copy with embedded chart data and materials for the render check.",
  ],
  slides: [
    "请选择 1 到 120 页的演示文稿。",
    "Choose a presentation of 1 to 120 slides.",
  ],
  "slide-reference": ["未找到清单指定的页。", "A referenced slide is missing."],
  notes: [
    "这一页缺少可读的演讲者备注。",
    "This slide is missing speaker notes.",
  ],
  "editable-text": [
    "未在指定页的可编辑正文中找到唯一的试改文字。",
    "The edit must identify one unique occurrence in editable slide text.",
  ],
  chart: [
    "指定页未找到对应的可编辑图表。",
    "No matching editable chart was found on this slide.",
  ],
  "chart-workbook": [
    "未能定位图表内嵌的工作表和数据范围。",
    "Could not locate the chart's embedded worksheet and data range.",
  ],
  "chart-values": [
    "图表值、内嵌工作表与清单不一致，或所选位置不是可直接编辑的数值。",
    "The chart, worksheet and manifest values differ, or the selected cell is not directly editable.",
  ],
  preview: [
    "预览与该版本不同。请从最终 PPTX 重新导出预览。",
    "The viewing copy differs from this version. Export it again from the final PPTX.",
  ],
  render: [
    "无法用本机工具渲染这份演示文稿。",
    "The local tools could not render this presentation.",
  ],
  "render-count": [
    "实际渲染页数与源稿不一致。",
    "The rendered page count differs from the source deck.",
  ],
  "render-text": [
    "试改文字未在原页和副本中按预期显示。",
    "The original and edited strings did not appear as expected on the rendered slide.",
  ],
  "render-chart": [
    "图表数据变了，但指定页面的画面没有变化。",
    "Editing the chart data did not change the rendered slide.",
  ],
};

export async function verifyPresentationDelivery(input: {
  cwd: string;
  manifest: string;
  capabilityRoot?: string;
  exportAllowed?: boolean;
  active: () => boolean;
  english: boolean;
}): Promise<
  Pick<
    WorkflowRecord,
    | "state"
    | "files"
    | "presentation"
    | "verificationError"
    | "verified"
    | "recheck"
  >
> {
  const say = (zh: string, en: string) => (input.english ? en : zh);
  const manifest = await workflowFile(input.cwd, input.manifest);
  let request: z.infer<typeof presentationDeliverySchema>;
  try {
    request = presentationDeliverySchema.parse(
      JSON.parse(manifest.data.toString("utf8")),
    );
  } catch {
    throw Error(
      say(
        "请按演示文稿交付格式填写核验清单。",
        "Use the presentation delivery manifest format.",
      ),
    );
  }
  const captured = new Map([[manifest.evidence.path, manifest.evidence]]);
  const capture = (file: Awaited<ReturnType<typeof workflowFile>>) => {
    const previous = captured.get(file.evidence.path);
    if (previous && previous.digest !== file.evidence.digest)
      throw Error(
        say(
          "材料在核验期间发生变化，请重试。",
          "A source changed during the check. Retry with the current files.",
        ),
      );
    captured.set(file.evidence.path, file.evidence);
    return file;
  };
  const officeFileLimit = 80 * 1024 ** 2;
  const deck = capture(
    await workflowFile(input.cwd, request.deck, officeFileLimit),
  );
  if (
    !/\.pptx$/i.test(deck.evidence.path) ||
    (request.previewPdf && !/\.pdf$/i.test(request.previewPdf))
  )
    throw Error(
      say(
        "请选择 PPTX 源稿和 PDF 预览。",
        "Use a PPTX source and a PDF viewing copy.",
      ),
    );
  let preview: Awaited<ReturnType<typeof workflowFile>> | undefined;
  let exportTo: string | undefined;
  if (request.previewPdf) {
    const project = await realpath(input.cwd);
    const destination = path.resolve(project, request.previewPdf);
    const parent = await realpath(path.dirname(destination));
    const target = path.join(parent, path.basename(destination));
    const relative = path.relative(project, target);
    if (
      !relative ||
      relative === ".." ||
      relative.startsWith(".." + path.sep) ||
      path.isAbsolute(relative)
    )
      throw Error(
        say(
          "请选择当前目录内的 PDF 预览位置。",
          "Choose a PDF viewing copy inside the working folder.",
        ),
      );
    const existing = await lstat(target).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (existing) {
      preview = capture(await workflowFile(input.cwd, target, officeFileLimit));
    } else {
      if (input.exportAllowed === false)
        throw Error(
          say(
            "当前是只读检查。可核对已有 PDF，或仅核验 PPTX。",
            "This is a read-only review. Check an existing PDF or verify the PPTX on its own.",
          ),
        );
      exportTo = target;
    }
  }
  const sources = new Map<
    number,
    PresentationReceipt["slides"][number]["sources"]
  >();
  const snippets = new Map<string, { body: string; path: string }>();
  const normalize = (value: string) =>
    value.normalize("NFKC").replace(/\s+/gu, "");
  for (const { slide, title, location, file, excerpt } of request.sources ??
    []) {
    let sourcePath;
    if (file) {
      if (excerpt) {
        let snippet = snippets.get(file);
        if (!snippet) {
          const source = capture(await workflowFile(input.cwd, file));
          const ext = path.extname(source.evidence.path).toLowerCase();
          const body =
            ext === ".docx"
              ? await wordBody(source.data)
              : [".txt", ".md", ".markdown", ".csv", ".tsv"].includes(ext)
                ? source.data.toString("utf8")
                : "";
          snippet = { body: normalize(body), path: source.evidence.path };
          snippets.set(file, snippet);
        }
        if (!snippet.body.includes(normalize(excerpt)))
          throw Error(
            say(
              "找不到指定的原文片段，请核对材料和页码。",
              "The quoted excerpt could not be read back from its source.",
            ) +
              " · " +
              title,
          );
        sourcePath = snippet.path;
      }
      if (!sourcePath) {
        const { evidence } = await workflowFingerprint(input.cwd, file);
        const previous = captured.get(evidence.path);
        if (previous && evidence.digest !== previous.digest)
          throw Error(
            say(
              "材料在核验期间发生变化，请重试。",
              "A source changed during the check. Retry with the current files.",
            ),
          );
        captured.set(evidence.path, evidence);
        sourcePath = evidence.path;
      }
    } else if (excerpt) {
      throw Error(
        say(
          "核对原文片段需要同一份项目内的材料。",
          "An excerpt check needs the corresponding local source file.",
        ),
      );
    }
    const list = sources.get(slide) ?? [];
    list.push({ title, location, ...(sourcePath && { file: sourcePath }) });
    sources.set(slide, list);
  }
  const missing = say(
    "本机缺少演示文稿核验所需的 Python 3、LibreOffice 或 Poppler。源稿可以照常打开。",
    "Presentation verification needs local Python 3, LibreOffice and Poppler. The source file can still be opened.",
  );
  const blocked = {
    state: "blocked" as const,
    files: [...captured.values()],
    verificationError: missing,
  };
  const script =
    input.capabilityRoot &&
    path.join(input.capabilityRoot, scriptDirectory, "verify_presentation.py");
  if (
    !script ||
    !(await access(script).then(
      () => true,
      () => false,
    ))
  )
    return blocked;
  const root = await mkdtemp(path.join(tmpdir(), "selfme-presentation-check-"));
  const controller = new AbortController();
  const watcher = setInterval(() => {
    if (!input.active()) controller.abort();
  }, 120).unref();
  try {
    await Promise.all([
      writeFile(path.join(root, "source.pptx"), deck.data, { flag: "wx" }),
      writeFile(
        path.join(root, "request.json"),
        JSON.stringify({ ...request, exportPdf: !!exportTo }),
        { flag: "wx" },
      ),
      ...(preview
        ? [
            writeFile(path.join(root, "preview.pdf"), preview.data, {
              flag: "wx",
            }),
          ]
        : []),
    ]);
    if (!input.active())
      throw Error(say("本轮已暂停或结束。", "The current turn has stopped."));
    const env = localCliEnvironment();
    let output: string | Buffer | undefined;
    for (const python of process.platform === "win32"
      ? ["python.exe", "python3.exe", "py.exe"]
      : ["python3"]) {
      try {
        const args = ["-I", "-B", script, root];
        if (python === "py.exe") args.unshift("-3");
        output = (
          await execLocalCli(python, args, {
            cwd: root,
            env,
            signal: controller.signal,
            timeout: 160_000,
            maxBuffer: 6_000_000,
            windowsHide: true,
          })
        ).stdout;
        break;
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === "ENOENT") continue;
        if (!input.active())
          throw Error(
            say("本轮已暂停或结束。", "The current turn has stopped."),
          );
        throw Error(
          say(
            "本机演示文稿核验未完成，请检查渲染器后重试。",
            "The presentation check did not finish. Check the local renderer and retry.",
          ),
        );
      }
    }
    if (output === undefined) return blocked;
    const decoded: unknown = JSON.parse(output.toString());
    const failure = z
      .object({
        issue: z.string(),
        slide: z.number().int().positive().optional().nullable(),
      })
      .safeParse(decoded);
    if (failure.success) {
      const [zh, en] = issues[failure.data.issue] ?? issues.package;
      const slide = failure.data.slide;
      throw Error(
        (slide ? say(`第 ${slide} 页 · `, `Slide ${slide} · `) : "") +
          say(zh, en),
      );
    }
    const result = resultSchema.parse(decoded);
    if (!input.active())
      throw Error(say("本轮已暂停或结束。", "The current turn has stopped."));
    if (result.blocked) return blocked;
    const presentation: PresentationReceipt = {
      deck: deck.evidence.path,
      ...(preview && { previewPdf: preview.evidence.path }),
      rendered: result.rendered,
      slides: result.slides.map((slide) => ({
        ...slide,
        sources: sources.get(slide.number) ?? [],
      })),
      textEditSlide: request.textEdit.slide,
      ...(request.chartEdit && {
        chartEdit: {
          slide: request.chartEdit.slide,
          points: request.chartEdit.values.length,
        },
      }),
    };
    for (const file of captured.values()) {
      const current = await workflowFingerprint(input.cwd, file.path).catch(
        () => undefined,
      );
      if (current?.evidence.digest !== file.digest)
        return {
          state: "stale",
          files: [...captured.values()],
          presentation,
          recheck: { file: file.path },
        };
    }
    if (exportTo) {
      if (!input.active())
        throw Error(say("本轮已暂停或结束。", "The current turn has stopped."));
      if ((await realpath(path.dirname(exportTo))) !== path.dirname(exportTo))
        throw Error(
          say(
            "预览目录发生变化，请重新选择。",
            "The preview folder changed. Choose it again.",
          ),
        );
      try {
        await copyFile(
          path.join(root, "verified.pdf"),
          exportTo,
          constants.COPYFILE_EXCL,
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST")
          throw Error(
            say(
              "预览文件已经存在。请核对该文件或选一个新文件名。",
              "The viewing copy already exists. Check it or choose a new filename.",
            ),
          );
        throw error;
      }
      const { evidence } = await workflowFingerprint(input.cwd, exportTo);
      captured.set(evidence.path, evidence);
      presentation.previewPdf = evidence.path;
    }
    return {
      state: "done",
      files: [...captured.values()],
      presentation,
      verified: say(
        "逐页渲染通过，已打开试改副本",
        "All slides rendered and the edited copies opened",
      ),
    };
  } finally {
    clearInterval(watcher);
    await rm(root, { recursive: true, force: true });
  }
}
