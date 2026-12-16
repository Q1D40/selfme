import { createRequire } from "node:module";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const pdf = dirname(require.resolve("pdfjs-dist/package.json"));
const folders = ["cmaps", "standard_fonts", "iccs", "wasm"];
const contentTypes = {
  bcmap: "application/octet-stream",
  icc: "application/octet-stream",
  otf: "font/otf",
  pfb: "application/octet-stream",
  ttf: "font/ttf",
  js: "text/javascript",
  wasm: "application/wasm",
};

export function pdfPreviewAssets() {
  return {
    name: "selfme-pdf-preview-assets",
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const url = new URL(request.url || "/", "http://localhost");
        const match = /(?:^|\/)pdf-preview\/([a-z_]+)\/([a-z0-9_+.-]+)$/i.exec(
          url.pathname,
        );
        if (!match || !folders.includes(match[1])) return next();
        const extension = match[2].split(".").at(-1);
        const contentType = contentTypes[extension];
        if (!contentType || !["GET", "HEAD"].includes(request.method)) {
          response.writeHead(404).end();
          return;
        }
        try {
          const content = await readFile(join(pdf, match[1], match[2]));
          response.writeHead(200, { "Content-Type": contentType });
          response.end(request.method === "HEAD" ? undefined : content);
        } catch {
          response.writeHead(404).end();
        }
      });
    },
    async generateBundle() {
      for (const folder of folders)
        for (const file of await readdir(join(pdf, folder)))
          this.emitFile({
            type: "asset",
            fileName: `pdf-preview/${folder}/${file}`,
            source: await readFile(join(pdf, folder, file)),
          });
      this.emitFile({
        type: "asset",
        fileName: "pdf-preview/LICENSE",
        source: await readFile(join(pdf, "LICENSE")),
      });
    },
  };
}
