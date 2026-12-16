import { randomUUID } from "node:crypto";
import { open, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import { Readable } from "node:stream";
import type { ResourceView } from "../../../packages/contracts/src/contracts.ts";
import { resourceFileStamp } from "../../../packages/contracts/src/resource-preview.ts";

export const filePreviewScheme = "selfme-asset";
type Asset = Extract<ResourceView, { kind: "asset" }>;

function byteRange(header: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2]) || !size) return null;
  const start = match[1]
    ? Number(match[1])
    : Math.max(0, size - Number(match[2]));
  const end =
    match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return Number.isSafeInteger(start) &&
    Number.isSafeInteger(end) &&
    start <= end
    ? { start, end }
    : null;
}

/** The URL contains an opaque ID issued only for a file resolved by the core. */
export class FilePreviewHost {
  private readonly files = new Map<string, Asset>();
  private readonly urls = new Map<string, string>();

  url(asset: Asset) {
    const key = JSON.stringify([asset.path, asset.fileStamp, asset.mime]);
    const existing = this.urls.get(key);
    if (existing) return existing;
    const id = randomUUID();
    const url = `${filePreviewScheme}://preview/${id}`;
    this.files.set(id, asset);
    this.urls.set(key, url);
    return url;
  }

  clear() {
    this.files.clear();
    this.urls.clear();
  }

  async serve(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const asset =
      url.hostname === "preview" && this.files.get(url.pathname.slice(1));
    if (!asset || url.search || !["GET", "HEAD"].includes(request.method))
      return new Response(null, { status: 404 });
    const headers = new Headers({
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Expose-Headers":
        "Accept-Ranges, Content-Length, Content-Range",
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
      "Content-Type": asset.mime,
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "X-Content-Type-Options": "nosniff",
    });
    try {
      if ((await realpath(asset.path)) !== asset.path)
        return new Response(null, { status: 409, headers });
      const file = await open(
        asset.path,
        constants.O_RDONLY |
          (constants.O_NONBLOCK ?? 0) |
          (constants.O_NOFOLLOW ?? 0),
      );
      let streaming = false;
      try {
        const info = await file.stat();
        if (!info.isFile() || resourceFileStamp(info) !== asset.fileStamp)
          return new Response(null, { status: 409, headers });
        const range = request.headers.get("range");
        const interval = range ? byteRange(range, info.size) : null;
        if (range && !interval) {
          headers.set("Content-Range", `bytes */${info.size}`);
          return new Response(null, { status: 416, headers });
        }
        const { start, end } = interval ?? { start: 0, end: info.size - 1 };
        if (interval)
          headers.set("Content-Range", `bytes ${start}-${end}/${info.size}`);
        headers.set("Content-Length", String(end - start + 1));
        const status = interval ? 206 : 200;
        if (request.method === "HEAD" || !info.size)
          return new Response(null, { status, headers });
        const stream = file.createReadStream({
          start,
          end,
          signal: request.signal,
        });
        const body = Readable.toWeb(
          stream,
        ) as unknown as ReadableStream<Uint8Array>;
        const response = new Response(body, { status, headers });
        streaming = true;
        return response;
      } finally {
        if (!streaming) await file.close();
      }
    } catch {
      return new Response(null, { status: 404, headers });
    }
  }
}
