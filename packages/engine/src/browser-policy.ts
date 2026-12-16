import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BrowserPreference } from "../../contracts/src/browser.ts";

export function publicSearchURL(
  query: string,
  via: "web" | "directory" = "web",
): string {
  if (via === "directory") {
    const lang = /\p{Script=Han}/u.test(query) ? "zh" : "en";
    const url = new URL(`https://${lang}.wikipedia.org/w/index.php`);
    url.searchParams.set("search", query);
    return url.href;
  }
  const url = new URL("https://www.bing.com/search");
  url.searchParams.set("q", query);
  return url.href;
}

export function isSearchResultsURL(value: string): boolean {
  try {
    const { hostname, pathname, searchParams } = new URL(value);
    if (
      (/(?:^|\/)(search|search-results|indexsearch)(?:\/|$)/i.test(pathname) ||
        pathname === "/") &&
      ["q", "query", "search", "keyword", "s"].some((key) =>
        searchParams.has(key),
      )
    )
      return true;
    if (
      (hostname === "www.wikidata.org" ||
        hostname.endsWith(".wikipedia.org")) &&
      (searchParams.has("search") || searchParams.has("srsearch"))
    )
      return true;
    return (
      (/^(?:www\.|cn\.)?bing\.com$/i.test(hostname) &&
        pathname === "/search" &&
        searchParams.has("q")) ||
      (/^(?:www\.|m\.)?baidu\.com$/i.test(hostname) &&
        pathname === "/s" &&
        (searchParams.has("wd") || searchParams.has("word"))) ||
      (/^(?:(?:html|lite|www)\.)?duckduckgo\.com$/i.test(hostname) &&
        searchParams.has("q")) ||
      (/^(?:www\.)?google\.com$/i.test(hostname) &&
        pathname === "/search" &&
        searchParams.has("q"))
    );
  } catch {
    return false;
  }
}

export function browserURL(value: string): string {
  if (value === "about:blank") return value;
  const u = new URL(value);
  if (!["http:", "https:"].includes(u.protocol) || u.username || u.password)
    throw Error("浏览器只打开不含登录凭据的 HTTP 或 HTTPS 地址。");
  return u.href;
}
export function displayBrowserURL(value: string): string {
  try {
    const u = new URL(value);
    u.username = "";
    u.password = "";
    const redact = (params: URLSearchParams) => {
      for (const key of [...params.keys()])
        if (
          /token|secret|password|api[-_]?key|authorization|session|^code$/i.test(
            key,
          )
        )
          params.set(key, "[redacted]");
    };
    redact(u.searchParams);
    if (/token|secret|password|api[-_]?key|authorization|session/i.test(u.hash))
      u.hash = "[redacted]";
    return u.href;
  } catch {
    return "";
  }
}
export function installedBrowser(
  provider: BrowserPreference = "auto",
): string | undefined {
  const choices: Record<string, string[]> =
    process.platform === "darwin"
      ? {
          chrome: [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            path.join(
              os.homedir(),
              "Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            ),
          ],
          edge: [
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
          ],
        }
      : process.platform === "win32"
        ? {
            chrome: [
              process.env.PROGRAMFILES,
              process.env["PROGRAMFILES(X86)"],
              process.env.LOCALAPPDATA,
            ]
              .filter(Boolean)
              .map((p) =>
                path.join(p!, "Google/Chrome/Application/chrome.exe"),
              ),
            edge: [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"]]
              .filter(Boolean)
              .map((p) =>
                path.join(p!, "Microsoft/Edge/Application/msedge.exe"),
              ),
          }
        : {
            chrome: [
              "/usr/bin/google-chrome",
              "/usr/bin/chromium",
              "/usr/bin/chromium-browser",
            ],
            edge: ["/usr/bin/microsoft-edge"],
          };
  return (
    provider === "auto"
      ? [...choices.chrome!, ...choices.edge!]
      : choices[provider]!
  ).find(existsSync);
}
