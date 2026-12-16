import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const appRoot = dirname(dirname(fileURLToPath(import.meta.url)));

export function sourceDigest(root, directories, files = []) {
  const paths = files.map((name) => join(root, name));
  function collect(directory) {
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      if (
        item.name.startsWith(".") ||
        item.name === "tests" ||
        /\.test\.[cm]?[jt]sx?$/.test(item.name)
      )
        continue;
      const file = join(directory, item.name);
      if (item.isDirectory()) collect(file);
      else if (item.isFile()) paths.push(file);
    }
  }
  directories.forEach((name) => collect(join(root, name)));
  const hash = createHash("sha256");
  for (const file of paths.sort()) {
    hash.update(relative(root, file).replaceAll("\\", "/"));
    hash.update("\0");
    hash.update(readFileSync(file));
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 16);
}

export const uiSourceVersion = (root = appRoot) =>
  "ui-" +
  sourceDigest(
    root,
    ["apps/studio/src", "packages/contracts/src", "resources"],
    ["package-lock.json", "apps/studio/vite.config.ts"],
  );

export function uiSourcePlugin() {
  return {
    name: "selfme-shared-ui-source",
    transformIndexHtml(html) {
      return html.replace(
        "</head>",
        `<meta name="selfme-ui-source" content="${uiSourceVersion()}">\n</head>`,
      );
    },
  };
}
