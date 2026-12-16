import path from "node:path";
import { DomUtils, parseDocument } from "htmlparser2";
import { chromium, type Browser, type Page } from "playwright-core";
import { z } from "zod";
import {
  brandDeliverySchema,
  type BrandReceipt,
} from "../../contracts/src/brand-workflow.ts";
import type { Artifact } from "../../contracts/src/contracts.ts";
import type { WorkflowRecord } from "../../contracts/src/workbench-workflow.ts";
import {
  workflowFile,
  workflowFingerprint,
  workflowPath,
} from "./workflow-evidence.ts";
import { previewAssetRoute, routePreviewProbe } from "./preview-probe.ts";

export const brandFormat = {
  schema: z.toJSONSchema(brandDeliverySchema, { target: "draft-7" }),
  handoff:
    "Write the JSON manifest in the project. Register the comparison board as a preview via selfme_present. Submit just the manifest path in files for record(done) on the brand-delivery stage.",
  board:
    'Use a static HTML board. For each direction show its actual color source on the same material and position via one <img data-brand-application="direction-id" src="relative-source.svg" width="96" height="96" alt="…">. Set a common display box on all application images. Exhibit the one-ink and small variants as well. Use relative files and include other board assets under assets in the manifest. Explain the intended material and final proof in the guide.',
  vectors:
    "Supply self-contained, editable SVG marks with viewBox and actual geometry. The one-ink mark must preserve the color mark's silhouette and render one solid ink. The small mark may use a simpler silhouette or reuse an existing file. Use smallPx for the true display size. Each direction represents a distinct mark. The browser tests an in-memory copy for recoloring and renders the actual mark at the declared small size.",
  guide:
    "The guide is editable Markdown and includes the exact hex values from each palette, color roles, type, font fallback, design rationale, and any checks left for an actual proof.",
};

type Source = Awaited<ReturnType<typeof workflowFile>>;
type Marks = { source: string; mono: string; small: string };
const origin = "http://selfme-brand.test";

async function inspectBoard(
  browser: Browser,
  board: string,
  assets: ReadonlyMap<string, Source>,
) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    javaScriptEnabled: false,
    serviceWorkers: "block",
  });
  try {
    const blocked = await routePreviewProbe(context, origin, assets);
    const page = await context.newPage();
    await page.goto(origin + board, { waitUntil: "load", timeout: 7000 });
    const images = await page
      .locator("img[data-brand-application]")
      .evaluateAll((nodes) =>
        nodes.map((node) => {
          const image = node as HTMLImageElement;
          const box = image.getBoundingClientRect();
          return {
            id: image.dataset.brandApplication,
            src: image.currentSrc,
            width: box.width,
            height: box.height,
            visible:
              image.naturalWidth > 0 &&
              box.width >= 1 &&
              box.height >= 1 &&
              image.checkVisibility({
                opacityProperty: true,
                visibilityProperty: true,
              }),
          };
        }),
      );
    return { images, blocked: [...blocked] };
  } finally {
    await context.close();
  }
}

async function renderMarks(page: Page, marks: Marks, smallPx: number) {
  return page.evaluate(
    async ({ marks, smallPx }) => {
      const namespaces = "http://www.w3.org/2000/svg";
      const shapes =
        "path, rect, circle, ellipse, polygon, polyline, line, text";
      const parser = new DOMParser();
      const serializer = new XMLSerializer();
      const checks = {
        read(mark: string) {
          const svg = parser.parseFromString(
            mark,
            "image/svg+xml",
          ).documentElement;
          const box = (svg.getAttribute("viewBox") ?? "")
            .trim()
            .split(/[\s,]+/u)
            .map(Number);
          if (
            svg.localName !== "svg" ||
            svg.namespaceURI !== namespaces ||
            box.length !== 4 ||
            !box.every(Number.isFinite) ||
            box[2] <= 0 ||
            box[3] <= 0 ||
            !svg.querySelector(shapes)
          )
            throw Error("geometry");
          if (
            /<!DOCTYPE|@import/i.test(mark) ||
            svg.querySelector(
              "image, script, foreignObject, audio, video, animate, animateMotion, animateTransform, set",
            )
          )
            throw Error("asset");
          for (const element of [svg, ...svg.querySelectorAll("*")])
            for (const attribute of element.attributes) {
              if (
                /^on/i.test(attribute.name) ||
                (attribute.localName === "href" &&
                  !attribute.value.startsWith("#"))
              )
                throw Error("asset");
            }
          for (const [, target] of mark.matchAll(/url\(\s*['"]?([^\s'")]+)/gi))
            if (!target.startsWith("#")) throw Error("asset");
          return svg;
        },
        async render(svg: Element, size: number) {
          const src = URL.createObjectURL(
            new Blob([serializer.serializeToString(svg)], {
              type: "image/svg+xml",
            }),
          );
          try {
            const image = new Image();
            image.src = src;
            await image.decode();
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = size;
            const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
            const scale =
              size / Math.max(image.naturalWidth, image.naturalHeight);
            const w = image.naturalWidth * scale,
              h = image.naturalHeight * scale;
            ctx.drawImage(image, (size - w) / 2, (size - h) / 2, w, h);
            const pixels = ctx.getImageData(0, 0, size, size).data;
            const mask = [];
            for (let i = 3; i < pixels.length; i += 4)
              mask.push(pixels[i] >= 96);
            return { pixels, mask };
          } finally {
            URL.revokeObjectURL(src);
          }
        },
        sameOutline(a: boolean[], b: boolean[]) {
          const union = a.filter((value, i) => value || b[i]).length;
          return union
            ? a.filter((value, i) => value && b[i]).length / union
            : 0;
        },
        solidInk(pixels: Uint8ClampedArray) {
          const solid = new Map<number, number>();
          for (let i = 0; i < pixels.length; i += 4) {
            if (pixels[i + 3] < 240) continue;
            const ink = pixels[i] * 65536 + pixels[i + 1] * 256 + pixels[i + 2];
            solid.set(ink, (solid.get(ink) ?? 0) + 1);
          }
          const [first] = [...solid].sort((a, b) => b[1] - a[1]);
          if (!first) return;
          const [ink] = first;
          const rgb = [ink >> 16, (ink >> 8) & 255, ink & 255];
          for (const other of solid.keys()) {
            const otherRgb = [other >> 16, (other >> 8) & 255, other & 255];
            if (rgb.some((channel, i) => Math.abs(channel - otherRgb[i]) > 3))
              return;
          }
          return "#" + ink.toString(16).padStart(6, "0");
        },
      };
      try {
        const original = checks.read(marks.source);
        const color = await checks.render(original, 96);
        const mono = await checks.render(checks.read(marks.mono), 96);
        const compact = await checks.render(checks.read(marks.small), smallPx);
        if (!compact.mask.some(Boolean)) return { issue: "blank" } as const;
        const ink = checks.solidInk(mono.pixels);
        if (!ink) return { issue: "ink" } as const;
        if (checks.sameOutline(color.mask, mono.mask) < 0.9)
          return { issue: "silhouette" } as const;

        // Repaint a copy of the drawable vector objects and verify the rendered change.
        const copy = document.importNode(original, true);
        const editable = [...copy.querySelectorAll<SVGElement>(shapes)];
        const firstVisible = color.mask.indexOf(true);
        const probe =
          color.pixels[firstVisible * 4] < 120 ? "#ed19cd" : "#164931";
        document.body.append(copy);
        try {
          for (const mark of editable) {
            if (mark.closest("clipPath, mask, marker")) continue;
            const { fill, stroke } = getComputedStyle(mark);
            if (fill !== "none")
              mark.style.setProperty("fill", probe, "important");
            if (stroke !== "none")
              mark.style.setProperty("stroke", probe, "important");
          }
        } finally {
          copy.remove();
        }
        const changed = await checks.render(copy, 96);
        if (
          !color.mask.some(
            (visible, i) =>
              visible &&
              changed.mask[i] &&
              color.pixels
                .subarray(i * 4, i * 4 + 3)
                .some(
                  (value, channel) =>
                    Math.abs(value - changed.pixels[i * 4 + channel]) > 16,
                ),
          )
        )
          return { issue: "paint" } as const;
        return { ink, mask: color.mask };
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : "";
        return { issue: message === "asset" ? "asset" : "geometry" } as const;
      }
    },
    { marks, smallPx },
  );
}

export async function verifyBrandDelivery(input: {
  cwd: string;
  manifest: string;
  artifacts: readonly Artifact[];
  active: () => boolean;
  executablePath?: string;
  english: boolean;
}): Promise<
  Pick<
    WorkflowRecord,
    "files" | "state" | "brand" | "verified" | "verificationError" | "recheck"
  >
> {
  const say = (zh: string, en: string) => (input.english ? en : zh);
  const manifest = await workflowFile(input.cwd, input.manifest);
  let data;
  try {
    data = brandDeliverySchema.parse(
      JSON.parse(manifest.data.toString("utf8")),
    );
  } catch {
    throw Error(
      say(
        "品牌核验清单格式不符，请按品牌交付格式填写。",
        "Use the brand delivery manifest format.",
      ),
    );
  }
  const files = new Map<string, Source>([[manifest.evidence.path, manifest]]);
  let bytes = manifest.data.length;
  async function read(filename: string) {
    const { relative } = await workflowPath(input.cwd, filename);
    const stored = files.get(relative);
    if (stored) return stored;
    const content = await workflowFile(input.cwd, filename);
    bytes += content.data.length;
    if (bytes > 24 * 1024 * 1024)
      throw Error(
        say(
          "待核对的品牌文件合计超过 24 MB。",
          "The brand files exceed 24 MB combined.",
        ),
      );
    files.set(relative, content);
    return content;
  }
  const board = await read(data.board),
    guide = await read(data.guide);
  const { resolved } = await workflowPath(input.cwd, board.evidence.path);
  const artifact = input.artifacts.find(
    (item) => item.kind === "preview" && item.path === resolved,
  );
  if (!artifact || !/\.html?$/i.test(resolved))
    throw Error(
      say(
        "请先将品牌对照稿登记为本地 HTML 预览。",
        "Register the local HTML comparison as a preview first.",
      ),
    );
  if (!/\.(?:md|markdown|txt)$/i.test(guide.evidence.path))
    throw Error(
      say(
        "请提供可编辑的配色与字体说明。",
        "Provide the color and type guide in Markdown or plain text.",
      ),
    );
  const guideText = guide.data.toString("utf8").toLowerCase();
  const boardDocument = parseDocument(board.data.toString("utf8"));
  const boardDirectory = path.posix.dirname(board.evidence.path);
  const applications = DomUtils.findAll(
    (tag) => tag.name === "img" && !!tag.attribs["data-brand-application"],
    boardDocument.children,
  );
  const dimensions = new Set<string>();
  const variants = ["source", "mono", "small"] as const;
  const sourceFiles = [];
  for (const direction of data.directions) {
    if (
      !direction.palette.every((swatch) =>
        guideText.includes(swatch.color.toLowerCase()),
      )
    )
      throw Error(
        direction.name +
          " · " +
          say(
            "指南缺少清单中的颜色值。",
            "The guide is missing one or more of the declared colors.",
          ),
      );
    const matches = applications.filter(
      (image) => image.attribs["data-brand-application"] === direction.id,
    );
    const { src, width, height, alt } = matches[0]?.attribs ?? {};
    if (
      matches.length !== 1 ||
      !src ||
      !alt?.trim() ||
      /^(?:[a-z]+:|[/\\])/i.test(src) ||
      !/^[1-9]\d{0,3}$/.test(width ?? "") ||
      !/^[1-9]\d{0,3}$/.test(height ?? "")
    )
      throw Error(
        direction.name +
          " · " +
          say(
            "对照稿需要一枚带尺寸与替代文字的应用标志。",
            "The comparison needs one application image with dimensions and alternative text.",
          ),
      );
    const linked = path.posix.join(boardDirectory, decodeURIComponent(src));
    const marks: Partial<Marks> = {};
    const paths: Partial<Marks> = {};
    for (const kind of variants) {
      const source = await read(direction[kind]);
      if (
        !source.evidence.path.toLowerCase().endsWith(".svg") ||
        source.data.length > 400_000
      )
        throw Error(
          direction.name +
            " · " +
            say(
              "请提供独立的 SVG 标志文件。",
              "Provide standalone SVG mark files.",
            ),
        );
      marks[kind] = source.data.toString("utf8");
      paths[kind] = source.evidence.path;
    }
    if (linked !== paths.source)
      throw Error(
        direction.name +
          " · " +
          say(
            "物料对照应直接使用本方向的彩色 SVG。",
            "The application must use this direction’s color SVG.",
          ),
      );
    dimensions.add(width + "×" + height);
    sourceFiles.push({
      direction,
      marks: marks as Marks,
      paths: paths as Marks,
    });
  }
  if (dimensions.size !== 1)
    throw Error(
      say(
        "请使用同样大小的应用展示框。",
        "Compare the applications in equal image boxes.",
      ),
    );
  for (const filename of data.assets ?? []) await read(filename);
  const evidence = [...files.values()].map((file) => file.evidence);
  const previewFiles = new Map<string, Source>();
  for (const file of files.values()) {
    const relative = path.posix.relative(boardDirectory, file.evidence.path);
    if (
      relative &&
      !relative.split("/").some((segment) => segment.startsWith("."))
    )
      previewFiles.set(
        previewAssetRoute(boardDirectory, file.evidence.path),
        file,
      );
  }
  if (!input.executablePath)
    return {
      files: evidence,
      state: "blocked",
      verificationError: say(
        "需要本机 Chrome 或 Edge 来渲染并核对标志。",
        "Chrome or Edge is needed to render and check the marks.",
      ),
    };

  const assertActive = () => {
    if (!input.active())
      throw Error(say("本轮已暂停或结束。", "The current turn has stopped."));
  };
  let browser: Browser | undefined;
  const until = Date.now() + 40_000;
  const watch = setInterval(() => {
    if (!input.active() || Date.now() >= until)
      void browser?.close().catch(() => {});
  }, 100).unref();
  const directions: BrandReceipt["directions"] = [];
  const masks: boolean[][] = [];
  const issues = {
    geometry: say(
      "SVG 缺少可渲染的矢量几何或有效画布。",
      "The SVG needs renderable vector geometry and a valid viewBox.",
    ),
    asset: say(
      "标志源稿需要自包含的矢量图形。",
      "Use a self-contained vector mark.",
    ),
    blank: say(
      "标志在约定的小尺寸里没有可见内容。",
      "No mark is visible at the requested small size.",
    ),
    ink: say(
      "单色稿需要只使用一种实色墨色。",
      "The single-ink mark should render in one solid color.",
    ),
    silhouette: say(
      "单色稿需要保留原标志的主体轮廓。",
      "Keep the main silhouette in the monochrome version.",
    ),
    paint: say(
      "未能在源稿副本上实际改色。",
      "Recoloring a copy of the vector source did not change its visible colors.",
    ),
  };
  try {
    assertActive();
    try {
      browser = await chromium.launch({
        executablePath: input.executablePath,
        headless: true,
        chromiumSandbox: true,
        timeout: 12_000,
      });
    } catch {
      return {
        files: evidence,
        state: "blocked",
        verificationError: say(
          "本机浏览器未能启动。",
          "The local browser did not start.",
        ),
      };
    }
    assertActive();
    const proof = await inspectBoard(
      browser,
      previewAssetRoute(boardDirectory, board.evidence.path),
      previewFiles,
    );
    if (proof.blocked.length)
      throw Error(
        say(
          "物料对照稿有无法加载的资源，请核对本地文件清单。",
          "The comparison has unloaded resources. Check the local asset list.",
        ) +
          " · " +
          proof.blocked.slice(0, 4).join(", "),
      );
    if (
      proof.images.length !== sourceFiles.length ||
      sourceFiles.some(({ direction, paths }) => {
        const image = proof.images.find(
          (candidate) => candidate.id === direction.id,
        );
        return (
          !image?.visible ||
          image.src !== origin + previewAssetRoute(boardDirectory, paths.source)
        );
      })
    )
      throw Error(
        say(
          "对照稿需要实际显示各方向的源图。",
          "Each source mark must be visible in the comparison.",
        ),
      );
    const [first, ...rest] = proof.images;
    if (
      rest.some(
        (image) =>
          Math.abs(image.width - first.width) > 1 ||
          Math.abs(image.height - first.height) > 1,
      )
    )
      throw Error(
        say(
          "对照稿中实际显示的标志框大小不一致。",
          "The applications render at different image box sizes.",
        ),
      );
    const page = await browser.newPage({
      offline: true,
      serviceWorkers: "block",
    });
    for (const { direction, marks, paths } of sourceFiles) {
      const result = await renderMarks(page, marks, data.smallPx);
      assertActive();
      if ("issue" in result && result.issue)
        throw Error(direction.name + " · " + issues[result.issue]);
      if (
        masks.some((prior) =>
          prior.every((pixel, i) => pixel === result.mask![i]),
        )
      )
        throw Error(
          direction.name +
            " · " +
            say(
              "这个方向沿用了同一图形轮廓，请作为配色版本记录或补一套不同的图形。",
              "This repeats another direction's shape. Treat it as a colorway or supply a distinct mark.",
            ),
        );
      masks.push(result.mask!);
      directions.push({
        id: direction.id,
        name: direction.name,
        ...paths,
        ink: result.ink!,
      });
    }
  } finally {
    clearInterval(watch);
    await browser?.close().catch(() => {});
  }
  assertActive();
  const brand = {
    artifactId: artifact.id,
    material: data.material,
    guide: guide.evidence.path,
    smallPx: data.smallPx,
    directions,
  };
  for (const file of evidence) {
    const current = await workflowFingerprint(input.cwd, file.path).catch(
      () => null,
    );
    if (current?.evidence.digest !== file.digest)
      return {
        files: evidence,
        brand,
        state: "stale",
        recheck: { file: file.path },
      };
  }
  return {
    files: evidence,
    brand,
    state: "done",
    verified: say(
      "已渲染各版并核对源稿改色",
      "Rendered the variants and checked recoloring",
    ),
  };
}
