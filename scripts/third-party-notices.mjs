import { existsSync } from "node:fs";
import { copyFile, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { extractFile } from "@electron/asar";

const manifest = /\/node_modules\/(?:@[^/]+\/)?[^/]+\/package\.json$/;
const notice = /^(?:licen[cs]e|notice|copying|copyright)(?:[._-].*)?$/i;
const installed = (relative) =>
  readFile(new URL("../node_modules/" + relative, import.meta.url), "utf8");

async function missingNotice(id, metadata) {
  // electron-builder excludes README files, including isarray's only license.
  if (id === "isarray@1.0.0" && metadata.license === "MIT") {
    const pkg = JSON.parse(await installed("isarray/package.json"));
    const text = (await installed("isarray/README.md")).split(
      /^## License\s*$/m,
    )[1];
    if (pkg.version === metadata.version && text?.includes("Copyright"))
      return text.trim();
  }
  // This release declares MIT and its author without a separate copyright line.
  if (
    id === "lazy-val@1.0.5" &&
    metadata.license === "MIT" &&
    metadata.author
  ) {
    const mit = await installed("electron/LICENSE");
    const terms = mit.match(/Permission is hereby granted[\s\S]+$/)?.[0];
    if (terms?.includes("THE SOFTWARE IS PROVIDED"))
      return [
        "Author: " + metadata.author,
        metadata.homepage,
        "License declared in package.json: MIT (standard terms below)",
        "",
        terms.trim(),
      ].join("\n");
  }
  throw new Error("缺少第三方许可文本，请核对 " + id);
}

async function highlightNotice() {
  const source = await readFile(
    new URL("../apps/studio/src/design-highlight.js", import.meta.url),
    "utf8",
  );
  const header = source
    .split("var hljs =", 1)[0]
    .match(/\/\*![\s\S]*?\*\//g)
    ?.join("\n");
  if (
    !header?.includes("BSD 3-Clause License") ||
    !header.includes("Highlight.js v")
  )
    throw new Error("缺少 Highlight.js 版本与许可声明。");
  return header;
}

async function iconNotice() {
  const source = await readFile(
    new URL("../apps/studio/src/icon-sprite.ts", import.meta.url),
    "utf8",
  );
  const text = source.match(/<!-- ([^<>]*?Lucide Icons[^<>]*?)-->/)?.[1];
  if (!text?.includes("ISC License") || !text.includes("Copyright"))
    throw new Error("缺少 Lucide 图标许可声明。");
  return text.replaceAll("\\n", "\n").trim();
}

function collectAssetNotices(renderer, files, read) {
  const required = [];
  const pdfRoot = "/dist/renderer/pdf-preview/";
  if (renderer.some((pkg) => pkg.name === "pdfjs-dist")) {
    for (const file of [
      "LICENSE",
      "cmaps/LICENSE",
      "iccs/LICENSE",
      "standard_fonts/LICENSE_FOXIT",
      "standard_fonts/LICENSE_LIBERATION",
      "wasm/LICENSE_JBIG2",
      "wasm/LICENSE_OPENJPEG",
      "wasm/LICENSE_QCMS",
      "wasm/LICENSE_QUICKJS",
      "wasm/LICENSE_PDFJS_JBIG2",
      "wasm/LICENSE_PDFJS_OPENJPEG",
      "wasm/LICENSE_PDFJS_QCMS",
      "wasm/LICENSE_PDFJS_QUICKJS",
    ])
      required.push(pdfRoot + file);
  }
  const decompiler =
    "/dist/capabilities/plugins/software-engineering/rea/macos/";
  if (files.some((file) => file.startsWith(decompiler + "decompile-")))
    required.push(decompiler + "NOTICE.txt", decompiler + "LICENSE.txt");
  // Keep credits readable without an ASAR extractor, including new PDF.js assets.
  const paths = new Set(required);
  for (const file of files) {
    if (file.startsWith(pdfRoot) && notice.test(path.posix.basename(file)))
      paths.add(file);
  }
  return [...paths].sort().map((file) => {
    const text = files.includes(file) && read(file);
    if (!text) throw new Error("安装包缺少资源声明 " + file);
    return "=== " + file.slice(1) + " ===\n\n" + text;
  });
}

async function collectNotices(archive, files) {
  const read = (file) =>
    extractFile(archive, file.slice(1)).toString("utf8").trim();
  const licenses = new Map();
  const add = (id, text) => {
    if (!text?.trim()) throw new Error("第三方许可文本为空，请核对 " + id);
    if (!licenses.has(id)) licenses.set(id, new Set());
    licenses.get(id).add(text.trim().replaceAll("\r\n", "\n"));
  };

  // Use what the builder actually shipped, including nested dependencies.
  const byDirectory = new Map();
  for (const file of files) {
    if (!notice.test(path.posix.basename(file))) continue;
    const directory = path.posix.dirname(file);
    if (!byDirectory.has(directory)) byDirectory.set(directory, []);
    byDirectory.get(directory).push(file);
  }
  for (const file of files.filter((entry) => manifest.test(entry))) {
    const pkg = JSON.parse(read(file));
    const id = pkg.name + "@" + pkg.version;
    const siblings = byDirectory.get(path.posix.dirname(file));
    if (
      siblings?.some((file) =>
        /^(?:licen[cs]e|copying)/i.test(path.posix.basename(file)),
      )
    ) {
      for (const sibling of siblings.sort()) add(id, read(sibling));
    } else add(id, await missingNotice(id, pkg));
  }
  if (!licenses.size) throw new Error("安装包没有可核对的运行依赖。");

  const renderer = JSON.parse(read("/dist/renderer/renderer-licenses.json"));
  if (!Array.isArray(renderer) || !renderer.length)
    throw new Error("界面构建缺少第三方依赖清单。");
  for (const { name, version, text } of renderer) {
    if (!name || !version) throw new Error("界面依赖缺少名称或版本。");
    add(name + "@" + version, text);
  }
  const assets = collectAssetNotices(renderer, files, read);
  const sampleFont = await readFile(
    new URL("../resources/noto-sans-sc-OFL.txt", import.meta.url),
    "utf8",
  );
  if (
    !sampleFont.includes("SIL OPEN FONT LICENSE Version 1.1") ||
    !sampleFont.includes("Copyright 2014-2021 Adobe")
  )
    throw new Error("中文示例 PDF 的字体许可或署名不完整。");
  add("Noto Sans SC (embedded PDF subsets)", sampleFont);
  const entries = [...licenses.keys()]
    .sort()
    .map((id) => ["=== " + id + " ===", ...licenses.get(id)].join("\n\n"));
  return [
    "SelfMe — Third-party notices",
    "JavaScript dependencies and embedded resources",
    ...entries,
    "=== Highlight.js ===\n\n" + (await highlightNotice()),
    "=== Lucide Icons ===\n\n" + (await iconNotice()),
    ...assets,
    "",
  ].join("\n\n");
}

export async function writeThirdPartyNotices(
  resources,
  archive,
  files,
  platform,
) {
  const text = await collectNotices(archive, files);
  const onMac = platform === "darwin" || platform === "mas";
  for (const name of ["LICENSE.electron.txt", "LICENSES.chromium.html"]) {
    const target = path.join(onMac ? resources : path.dirname(resources), name);
    // A custom macOS electronDist supplies these beside Electron.app.
    if (onMac && !existsSync(target)) {
      const source = name === "LICENSE.electron.txt" ? "LICENSE" : name;
      await copyFile(
        new URL("../node_modules/electron/dist/" + source, import.meta.url),
        target,
      );
    }
    const info = await stat(target);
    if (!info.isFile() || !info.size)
      throw new Error("缺少运行环境声明 " + name);
  }
  await writeFile(path.join(resources, "THIRD_PARTY_NOTICES.txt"), text);
}
