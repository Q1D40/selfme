import { lookup } from "node:dns/promises";
import type { LookupAddress } from "node:dns";
import { get as httpGet } from "node:http";
import { get as httpsGet } from "node:https";
import type { ClientRequest, IncomingMessage } from "node:http";
import { isIP } from "node:net";
import { getCACertificates } from "node:tls";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import ipaddr from "ipaddr.js";

const identity = "SelfMe/0.1 (+https://github.com/Q1D40/selfme)";
const credentialParameter =
  /^(?:(?:access|refresh|id)[_-]?token|token|authorization|auth|cookie|session(?:id)?|signature|sig|key|api[-_]?key|password|credential|client_secret|code|x-amz-.+|x-goog-.+)$/i;
let trustedRoots: string[] | undefined;
function lookupPublicHost(host: string, signal: AbortSignal) {
  return new Promise<LookupAddress[]>((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    lookup(host, { all: true })
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", cancel));
  });
}

export function publicAddress(address: string): boolean {
  if (!ipaddr.isValid(address)) return false;
  const ip = ipaddr.process(address);
  // Only globally routed unicast addresses may be contacted. IPv6 transition
  // mechanisms can encapsulate a private IPv4 destination.
  return (
    ip.range() === "unicast" &&
    (ip.kind() === "ipv4" || (ip.toByteArray()[0] & 0xe0) === 0x20)
  );
}

// A system tunnel may return RFC 2544 / RFC 5180 synthetic addresses for
// public DNS names. Keep its routing and require normal hostname-verified TLS;
// never accept such an IP literal, HTTP endpoint or private LAN destination.
export function canDialPublic(url: URL, address: string): boolean {
  if (publicAddress(address)) return true;
  if (
    url.protocol !== "https:" ||
    isIP(url.hostname.replace(/^\[|\]$/g, "")) ||
    !ipaddr.isValid(address)
  )
    return false;
  const ip = ipaddr.process(address);
  return ip.kind() === "ipv4"
    ? ip.match(ipaddr.parseCIDR("198.18.0.0/15"))
    : ip.match(ipaddr.parseCIDR("2001:2::/48"));
}

export function publicWebURL(input: string, base?: string): URL | undefined {
  const url = URL.parse(input, base);
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port
  )
    return;
  const host = url.hostname
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^\[|\]$/g, "");
  if (
    isIP(host)
      ? !publicAddress(host)
      : !host.includes(".") ||
        /(?:^|\.)(?:localhost|local|internal|home|lan|arpa|test|invalid|onion)$/.test(
          host,
        )
  )
    return;
  if ([...url.searchParams.keys()].some((key) => credentialParameter.test(key)))
    return;
  url.hash = "";
  return url;
}

export interface PublicResponse {
  url: string;
  status: number;
  type: string;
  data: Buffer;
  headers?: Record<string, string>;
}
export type PublicRequest = (
  url: URL,
  signal: AbortSignal,
) => Promise<PublicResponse>;

/** No browser cookies, system credentials or caller-controlled headers. Validate and
 * pin each destination (including redirects) to the public address used by the socket. */
export async function requestPublic(
  initial: URL,
  signal: AbortSignal,
  follow = true,
  browser?: {
    maxBytes: number;
    language: string;
    allow?: (url: URL) => boolean;
  },
): Promise<PublicResponse> {
  let url = publicWebURL(initial.href);
  const visited = new Set<string>();
  while (url && visited.size < 6 && !visited.has(url.href)) {
    signal.throwIfAborted();
    if (browser?.allow && !browser.allow(url))
      throw Error("网页跳转超出本次核验范围。");
    visited.add(url.href);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const addresses = isIP(host)
      ? [{ address: host, family: isIP(host) }]
      : await lookupPublicHost(host, signal);
    signal.throwIfAborted();
    if (
      !addresses.length ||
      !addresses.every(({ address }) => canDialPublic(url!, address))
    )
      throw Error("仅支持读取公开网络地址。");
    const get = url.protocol === "https:" ? httpsGet : httpGet;
    let req!: ClientRequest;
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      req = get(
        url!,
        {
          agent: false,
          signal,
          ...(url!.protocol === "https:" && {
            ca: (trustedRoots ??= [
              ...new Set([
                ...getCACertificates("default"),
                ...getCACertificates("system"),
              ]),
            ]),
          }),
          lookup: (_name, options, callback) => {
            if (options.all) callback(null, addresses);
            else callback(null, addresses[0].address, addresses[0].family);
          },
          headers: {
            "User-Agent": identity,
            Accept: "*/*",
            "Accept-Encoding": "gzip, deflate, br",
            ...(browser && { "Accept-Language": browser.language }),
          },
        },
        resolve,
      );
      req.once("error", reject);
    });
    const status = response.statusCode ?? 0;
    if (
      [301, 302, 303, 307, 308].includes(status) &&
      response.headers.location
    ) {
      url = publicWebURL(response.headers.location, url.href);
      response.destroy();
      if (!follow && url)
        return {
          url: initial.href,
          status,
          type: "",
          data: Buffer.alloc(0),
          headers: { location: url.href },
        };
      continue;
    }
    const limit = browser?.maxBytes ?? 4 * 1024 * 1024;
    try {
      if (Number(response.headers["content-length"]) > limit)
        throw Error("网页超过本次读取大小。");
      const encoding = response.headers["content-encoding"]?.toLowerCase();
      const decoder =
        encoding === "gzip"
          ? createGunzip()
          : encoding === "br"
            ? createBrotliDecompress()
            : encoding === "deflate"
              ? createInflate()
              : undefined;
      if (encoding && encoding !== "identity" && !decoder)
        throw Error("网页返回了不支持的内容编码。");
      if (decoder) response.once("error", (error) => decoder.destroy(error));
      const body = decoder ? response.pipe(decoder) : response;
      const chunks: Buffer[] = [];
      let size = 0;
      try {
        for await (const chunk of body) {
          const bytes = Buffer.from(chunk);
          size += bytes.length;
          if (size > limit) throw Error("网页超过本次读取大小。");
          chunks.push(bytes);
        }
      } finally {
        decoder?.destroy();
      }
      const headers: Record<string, string> = {};
      for (const key of [
        "content-type",
        "content-security-policy",
        "x-content-type-options",
        "access-control-allow-origin",
        "cross-origin-resource-policy",
        "referrer-policy",
        "retry-after",
        ...(browser
          ? [
              "cross-origin-embedder-policy",
              "cross-origin-opener-policy",
              "access-control-expose-headers",
              "content-language",
            ]
          : []),
      ]) {
        const v = response.headers[key];
        if (typeof v === "string") headers[key] = v;
      }
      return {
        url: url.href,
        status,
        type: response.headers["content-type"] ?? "",
        data: Buffer.concat(chunks),
        headers,
      };
    } finally {
      response.destroy();
      req.destroy();
    }
  }
  throw Error("网页跳转目标不可公开读取，或重定向次数过多。");
}

export function responseText(response: PublicResponse): string {
  const prefix = response.data.subarray(0, 2048).toString("latin1");
  const charset =
    /charset\s*=\s*["']?([\w.-]+)/i.exec(response.type)?.[1] ??
    (response.type.includes("html")
      ? /<meta\b[^>]*charset\s*=\s*["']?([\w.-]+)/i.exec(prefix)?.[1]
      : undefined);
  try {
    return new TextDecoder(charset || "utf-8").decode(response.data);
  } catch {
    return response.data.toString("utf8");
  }
}
