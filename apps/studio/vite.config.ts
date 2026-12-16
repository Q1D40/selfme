import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { randomBytes } from "node:crypto";
import { uiSourcePlugin } from "../../scripts/ui-source.mjs";
import { pdfPreviewAssets } from "../../scripts/pdf-preview-assets.mjs";

export default defineConfig(({ command }) => ({
  root: "apps/studio/src",
  base: "./",
  publicDir: "../../../resources",
  html: command === "serve" ? { cspNonce: "__SELFME_CSP_NONCE__" } : undefined,
  plugins: [
    react(),
    uiSourcePlugin(),
    pdfPreviewAssets(),
    {
      name: "selfme-development-csp",
      transformIndexHtml: {
        order: "post",
        handler(html) {
          if (command !== "serve") return html;
          const nonce = randomBytes(18).toString("base64");
          return html
            .replace(
              "script-src 'self';",
              `script-src 'self' 'nonce-${nonce}';`,
            )
            .replaceAll("__SELFME_CSP_NONCE__", nonce);
        },
      },
    },
  ],
  build: {
    outDir: "../../../dist/renderer",
    emptyOutDir: true,
    // Includes renderer-only dependencies that are absent from node_modules in app.asar.
    license: { fileName: "renderer-licenses.json" },
    // The renderer runs in Electron's Chromium, not Safari. Preserve standard
    // backdrop-filter instead of reducing it to the unsupported WebKit alias.
    cssTarget: "chrome120",
  },
}));
