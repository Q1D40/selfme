import { createServer, type Server } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { constants, realpathSync, statSync } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type {
  ArtifactInput,
  ResourceView,
} from "../../contracts/src/contracts.ts";
import {
  canOpenLocalResource,
  isOpaqueResourceFile,
  resourceFileStamp,
  resourceAssetFormat,
  type LocalResourceFile,
} from "../../contracts/src/resource-preview.ts";
import {
  verifyWordPackage,
  wordPreviewFileLimit,
  zipContents,
} from "./preview-archives.ts";
import { businessFileLimit, spreadsheetPreview } from "./business-tables.ts";
import { workflowFile } from "./workflow-evidence.ts";

const textExtensions = new Set([
  ".md",
  ".mdx",
  ".markdown",
  ".txt",
  ".json",
  ".jsonl",
  ".ndjson",
  ".yaml",
  ".yml",
  ".toml",
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".ts",
  ".tsx",
  ".css",
  ".scss",
  ".sass",
  ".less",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".c",
  ".h",
  ".cc",
  ".cpp",
  ".hpp",
  ".cs",
  ".fs",
  ".swift",
  ".kt",
  ".kts",
  ".rb",
  ".php",
  ".lua",
  ".dart",
  ".vue",
  ".svelte",
  ".sh",
  ".bash",
  ".zsh",
  ".ps1",
  ".bat",
  ".cmd",
  ".sql",
  ".xml",
  ".csv",
  ".tsv",
  ".ini",
  ".properties",
  ".log",
]);
const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".markdown": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".pdf": "application/pdf",
};
export function previewContentType(file: string) {
  return mime[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}
const contained = (root: string, candidate: string) => {
  const relative = path.relative(root, candidate);
  return (
    !relative ||
    (!relative.startsWith(".." + path.sep) &&
      relative !== ".." &&
      !path.isAbsolute(relative))
  );
};

export interface PreviewIdentity {
  /** The actual HTML entry, independent of a directory or symlink alias. */
  path: string;
  root: string;
  resourceKey: string;
  serviceKey: string;
}

function previewIdentity(file: string): PreviewIdentity {
  const root = path.dirname(file);
  return {
    path: file,
    root,
    resourceKey: "preview:" + pathToFileURL(file).href,
    serviceKey:
      "selfme-preview:" + createHash("sha256").update(root).digest("hex"),
  };
}

function localLocation(href: string): string {
  let location: string;
  if (href.startsWith("file:")) location = fileURLToPath(new URL(href));
  else {
    if (/^[a-z][\w+.-]*:/i.test(href) && !/^[A-Za-z]:[\\/]/.test(href))
      throw new Error("不支持这种本地链接。");
    location = decodeURIComponent(href.split(/[?#]/, 1)[0]);
  }
  return location.replace(/:\d+(?::\d+)?$/u, "");
}

const fileTextLimit = 512 * 1024;
const conventionalTextNames = new Set([
  "README",
  "LICENSE",
  "CHANGELOG",
  "DOCKERFILE",
  "MAKEFILE",
  "PROCFILE",
  "GEMFILE",
  "RAKEFILE",
  "JUSTFILE",
  ".GITIGNORE",
  ".EDITORCONFIG",
]);

function fileText(bytes: Buffer, truncated: boolean, knownText: boolean) {
  const bom =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : "utf-8";
  if (bom === "utf-8" && bytes.includes(0)) return undefined;
  if (knownText || bom !== "utf-8") {
    return new TextDecoder(bom).decode(bytes, { stream: truncated });
  }
  // Unknown formats are text only when their checked prefix is valid UTF-8
  // and contains no binary control bytes.
  if (bytes.some((byte) => byte < 32 && ![9, 10, 12, 13].includes(byte)))
    return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes, {
      stream: truncated,
    });
  } catch {
    return undefined;
  }
}

function validHtml(file: string): boolean {
  return [".html", ".htm"].includes(path.extname(file).toLowerCase());
}
export function webResource(
  href: string,
  title = "网页",
): Extract<ResourceView, { kind: "web" }> {
  const url = new URL(href);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error("仅支持普通 HTTP 或 HTTPS 网页链接。");
  return {
    kind: "web",
    title,
    url: url.href,
    local: ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname),
  };
}

/** Local previews serve files only. They never execute project scripts outside the CLI sandbox. */
export class Resources {
  private previews = new Map<
    string,
    Promise<{ server: Server; url: string }>
  >();
  private livePreviews = new Map<string, { server: Server; url: string }>();
  private previewAliases = new Map<
    string,
    { key: string; suffix: string; url: string }
  >();
  private previewErrors = new Map<string, string>();
  private previewUrls = new Map<string, string>();
  private previewIdentities = new Map<string, PreviewIdentity>();
  private previewRoots = new Set<string>();
  private closing = false;

  async localPath(
    projectRoot: string,
    href: string,
    basePath?: string,
  ): Promise<string> {
    const root = await realpath(projectRoot);
    if (root !== projectRoot)
      throw new Error("项目文件夹的位置已经变化，请先重新确认项目。");
    let base = root;
    if (basePath) {
      const resolved = await realpath(basePath);
      if (!contained(root, resolved))
        throw new Error("文件位置不属于当前项目。");
      base = (await stat(resolved)).isDirectory()
        ? resolved
        : path.dirname(resolved);
    }
    // Registered files and raw local links can contain percent signs or #.
    // Try their literal location before interpreting URI escapes or anchors.
    const raw =
      !href.startsWith("file:") &&
      (!/^[a-z][\w+.-]*:/i.test(href) || path.isAbsolute(href))
        ? await realpath(path.resolve(base, href)).catch(() => undefined)
        : undefined;
    const resolved =
      raw ??
      (await (async () => {
        const location = localLocation(href);
        return realpath(path.resolve(base, location)).catch(() => {
          throw new Error("找不到这个项目文件，文件可能已移动或删除。");
        });
      })());
    if (!contained(root, resolved))
      throw new Error("这个本地链接超出了当前项目。请先打开它所属的项目。");
    return resolved;
  }

  async file(
    projectRoot: string,
    href: string,
    basePath?: string,
  ): Promise<LocalResourceFile> {
    const path = await this.localPath(projectRoot, href, basePath);
    const info = await stat(path);
    const kind = info.isDirectory() ? "folder" : info.isFile() ? "file" : null;
    if (!kind) throw new Error("这个位置不是普通文件或目录。");
    return {
      path,
      kind,
      canOpen: canOpenLocalResource(path, kind),
      stamp: resourceFileStamp(info),
    };
  }

  async inspect(
    projectRoot: string,
    input: ArtifactInput,
  ): Promise<ArtifactInput> {
    if (input.kind === "web")
      return { ...input, url: webResource(input.url!, input.title).url };
    const target = await this.localPath(projectRoot, input.path!);
    const info = await stat(target);
    if (input.kind === "folder" && !info.isDirectory())
      throw new Error("目录产物需要指向项目内的文件夹。");
    if (input.kind === "file" && !info.isFile())
      throw new Error("文件产物需要指向实际文件。");
    if (input.kind === "preview")
      return {
        ...input,
        path: (await this.previewIdentity(projectRoot, target)).path,
      };
    return { ...input, path: target };
  }

  async resolve(
    projectRoot: string,
    href: string,
    basePath?: string,
    options?: { selectedFile: string },
  ): Promise<ResourceView> {
    if (/^https?:\/\//i.test(href)) return webResource(href);
    const target = await this.localPath(projectRoot, href, basePath);
    if (options && target !== options.selectedFile)
      throw Error("样例材料的位置已变化，请重新选择文件。");
    const info = await stat(target);
    if (options && !info.isFile()) throw Error("请为样例选择普通文件。");
    const title = path.basename(target);
    if (info.isDirectory()) return { kind: "folder", title, path: target };
    if (!info.isFile()) throw new Error("这个位置不是普通文件或目录。");
    const extension = path.extname(target).toLowerCase();
    const markup = extension === ".html" || extension === ".htm";
    // An explicit grant covers one document; a website preview would also serve sibling files.
    if (markup && !options) return this.preview(projectRoot, target, title);
    if (extension === ".zip") {
      try {
        return {
          kind: "archive",
          title,
          path: target,
          fileStamp: resourceFileStamp(info),
          ...(await zipContents(target)),
        };
      } catch {
        return {
          kind: "archive",
          title,
          path: target,
          entries: [],
          entryCount: 0,
          fileStamp: resourceFileStamp(info),
          previewError: "无法读取此 ZIP 的文件清单。",
        };
      }
    }
    if (extension === ".xlsx" && info.size <= businessFileLimit) {
      try {
        const { data } = await workflowFile(
          path.dirname(target),
          target,
          businessFileLimit,
        );
        const table = await spreadsheetPreview(title, data);
        return {
          kind: "text",
          title,
          path: target,
          ...table,
          truncated: false,
          baseUrl: "",
          fileStamp: resourceFileStamp(info),
        };
      } catch {
        return { kind: "file", title, path: target };
      }
    }
    const asset = resourceAssetFormat(target);
    if (asset) {
      const [format, mime] = asset;
      let previewError: string | undefined;
      if (format === "word") {
        await verifyWordPackage(target, info.size).catch(() => {
          previewError =
            info.size > wordPreviewFileLimit
              ? "此 Word 文件较大，请用系统应用打开。"
              : "无法预览此 Word 文档，请用系统应用打开。";
        });
      }
      return {
        kind: "asset",
        format,
        mime,
        size: info.size,
        title,
        path: target,
        fileStamp: resourceFileStamp(info),
        previewError,
      };
    }
    if (
      !markup &&
      (isOpaqueResourceFile(target) ||
        (canOpenLocalResource(target, "file") &&
          !textExtensions.has(extension)))
    )
      return { kind: "file", title, path: target };

    const handle = await open(
      target,
      options ? constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) : "r",
    );
    try {
      const size = await handle.stat();
      if (!size.isFile()) throw new Error("这个位置不是普通文件或目录。");
      const buffer = Buffer.alloc(Math.min(size.size, fileTextLimit));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const truncated = size.size > bytesRead;
      const content = fileText(
        buffer.subarray(0, bytesRead),
        truncated,
        textExtensions.has(extension) ||
          conventionalTextNames.has(title.toUpperCase()),
      );
      if (content === undefined) return { kind: "file", title, path: target };
      return {
        kind: [".md", ".markdown"].includes(extension) ? "markdown" : "text",
        title,
        path: target,
        content,
        truncated,
        baseUrl: pathToFileURL(target).href,
        fileStamp: resourceFileStamp(size),
      };
    } finally {
      await handle.close();
    }
  }

  async htmlEntry(
    projectRoot: string,
    target: string,
  ): Promise<{ root: string; file: string }> {
    target = await this.localPath(projectRoot, target);
    const info = await stat(target);
    const file = info.isDirectory()
      ? await this.localPath(projectRoot, path.join(target, "index.html"))
      : target;
    if (!(await stat(file)).isFile() || !validHtml(file))
      throw new Error("静态预览需要 HTML 文件，或包含 index.html 的目录。");
    return { root: path.dirname(file), file };
  }

  private rememberIdentity(
    projectRoot: string,
    target: string,
    identity: PreviewIdentity,
  ): void {
    this.previewRoots.add(projectRoot);
    this.previewIdentities.set(projectRoot + "\0" + target, identity);
    this.previewIdentities.set(projectRoot + "\0" + identity.path, identity);
    const suffix = path.basename(identity.path);
    for (const alias of [target, identity.path]) {
      const previous = this.previewAliases.get(alias);
      this.previewAliases.set(alias, {
        key: identity.serviceKey,
        suffix: encodeURIComponent(suffix),
        url: previous?.key === identity.serviceKey ? previous.url : "",
      });
    }
  }

  /** Check a preview without launching it. Registration and starts revalidate. */
  async previewIdentity(
    projectRoot: string,
    target: string,
  ): Promise<PreviewIdentity> {
    const entry = await this.htmlEntry(projectRoot, target);
    const identity = previewIdentity(entry.file);
    this.rememberIdentity(projectRoot, target, identity);
    return { ...identity };
  }

  /** Read-only projection of persisted aliases; invalid targets are never guessed.
   * Successful projections are cached. Opening/starting always revalidates them. */
  previewIdentityFor(
    projectRoot: string,
    target: string,
  ): PreviewIdentity | null {
    const cached = this.previewIdentities.get(projectRoot + "\0" + target);
    if (cached) return { ...cached };
    try {
      const root = realpathSync(projectRoot);
      if (root !== projectRoot) return null;
      const location = localLocation(target);
      const resolved = realpathSync(
        path.isAbsolute(location) ? location : path.resolve(root, location),
      );
      if (!contained(root, resolved)) return null;
      const file = realpathSync(
        statSync(resolved).isDirectory()
          ? path.join(resolved, "index.html")
          : resolved,
      );
      if (
        !contained(root, file) ||
        !statSync(file).isFile() ||
        !validHtml(file)
      )
        return null;
      const identity = previewIdentity(file);
      this.rememberIdentity(projectRoot, target, identity);
      return { ...identity };
    } catch {
      return null;
    }
  }

  private previewAlias(target: string) {
    const known = this.previewAliases.get(target);
    if (known) return known;
    for (const root of this.previewRoots) {
      if (this.previewIdentityFor(root, target))
        return this.previewAliases.get(target);
    }
    return undefined;
  }

  async preview(
    projectRoot: string,
    target: string,
    title: string,
  ): Promise<Extract<ResourceView, { kind: "web" }>> {
    if (this.closing) throw new Error("预览服务正在退出。");
    const identity = await this.previewIdentity(projectRoot, target);
    const key = identity.serviceKey;
    const suffix = encodeURIComponent(path.basename(identity.path));
    let pending = this.previews.get(key);
    if (!pending) {
      this.previewErrors.delete(key);
      pending = this.startPreview(projectRoot, identity.root).then(
        (preview) => {
          this.livePreviews.set(key, preview);
          this.previewUrls.set(key, preview.url);
          preview.server.on("error", (error) =>
            this.previewErrors.set(key, error.message),
          );
          return preview;
        },
      );
      this.previews.set(key, pending);
      void pending.catch((error) => {
        this.previewErrors.set(
          key,
          error instanceof Error ? error.message : "无法启动预览服务。",
        );
        if (this.previews.get(key) === pending) this.previews.delete(key);
      });
    }
    const preview = await pending;
    this.previewAliases.set(target, { key, suffix, url: preview.url + suffix });
    return {
      kind: "web",
      title,
      local: true,
      url: preview.url + suffix,
      filePath: identity.path,
    };
  }

  previewState(target: string): {
    id: string;
    state: "running" | "stopped" | "failed";
    url: string;
    error?: string;
  } {
    const entry = this.previewAlias(target);
    if (!entry)
      return {
        id:
          "selfme-preview-unresolved:" +
          createHash("sha256").update(target).digest("hex"),
        state: "stopped",
        url: "",
      };
    const error = this.previewErrors.get(entry.key);
    const url = this.previewUrls.get(entry.key);
    const latestUrl = url ? url + entry.suffix : entry.url;
    if (error) return { id: entry.key, state: "failed", url: latestUrl, error };
    const live = this.livePreviews.get(entry.key);
    return live?.server.listening
      ? { id: entry.key, state: "running", url: live.url + entry.suffix }
      : { id: entry.key, state: "stopped", url: latestUrl };
  }

  async stopPreview(target: string): Promise<void> {
    const entry = this.previewAlias(target);
    if (!entry) return;
    const pending = this.previews.get(entry.key);
    if (!pending) return;
    this.previews.delete(entry.key);
    const result = await pending.catch(() => null);
    if (!result) return;
    if (this.livePreviews.get(entry.key) === result)
      this.livePreviews.delete(entry.key);
    result.server.closeAllConnections();
    await new Promise<void>((resolve) => result.server.close(() => resolve()));
  }

  private async startPreview(
    projectRoot: string,
    root: string,
  ): Promise<{ server: Server; url: string }> {
    const token = randomBytes(18).toString("hex");
    const prefix = "/" + token + "/";
    let expectedHost = "";
    let cookieName = "";
    const server = createServer((request, response) => {
      void (async () => {
        if (request.headers.host !== expectedHost) {
          response.writeHead(403);
          response.end();
          return;
        }
        if (request.method !== "GET" && request.method !== "HEAD") {
          response.writeHead(405, { Allow: "GET, HEAD" });
          response.end();
          return;
        }
        const url = new URL(request.url ?? "/", "http://" + expectedHost);
        const authorizedEntry = url.pathname.startsWith(prefix);
        const cookies = (request.headers.cookie ?? "")
          .split(";")
          .map((cookie) => cookie.trim());
        if (!authorizedEntry && !cookies.includes(cookieName + "=" + token)) {
          response.writeHead(404);
          response.end();
          return;
        }
        const relative =
          decodeURIComponent(
            authorizedEntry
              ? url.pathname.slice(prefix.length)
              : url.pathname.slice(1),
          ) || "index.html";
        if (relative.split(/[\\/]/).some((part) => part.startsWith("."))) {
          response.writeHead(404);
          response.end();
          return;
        }
        const file = await this.localPath(
          projectRoot,
          path.resolve(root, relative),
        );
        if (!contained(root, file) || !(await stat(file)).isFile())
          throw new Error("not found");
        const handle = await open(file, "r");
        response.setHeader("Content-Type", previewContentType(file));
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.setHeader("Referrer-Policy", "no-referrer");
        response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
        response.setHeader("Cache-Control", "no-store");
        if (authorizedEntry)
          response.setHeader(
            "Set-Cookie",
            `${cookieName}=${token}; HttpOnly; SameSite=Strict; Path=/`,
          );
        const info = await handle.stat();
        response.setHeader("Content-Length", info.size);
        if (request.method === "HEAD") {
          await handle.close();
          response.end();
          return;
        }
        const stream = handle.createReadStream();
        stream.on("error", () => response.destroy());
        response.on("close", () => stream.destroy());
        stream.pipe(response);
      })().catch(() => {
        if (!response.headersSent) response.writeHead(404);
        response.end("找不到预览文件。");
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("无法启动本地预览。");
    expectedHost = "127.0.0.1:" + address.port;
    cookieName = "selfme_preview_" + address.port;
    return { server, url: "http://" + expectedHost + prefix };
  }

  async close(): Promise<void> {
    this.closing = true;
    const previews = await Promise.allSettled(this.previews.values());
    await Promise.all(
      previews
        .filter((result) => result.status === "fulfilled")
        .map(
          (result) =>
            new Promise<void>((resolve) => {
              result.value.server.closeAllConnections();
              result.value.server.close(() => resolve());
            }),
        ),
    );
    this.previews.clear();
    this.livePreviews.clear();
    this.previewAliases.clear();
    this.previewErrors.clear();
    this.previewUrls.clear();
    this.previewIdentities.clear();
    this.previewRoots.clear();
  }
}
