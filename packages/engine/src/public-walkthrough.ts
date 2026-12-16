import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import type { BrowserContext } from "playwright-core";
import { displayBrowserURL } from "./browser-policy.ts";
import { publicWebURL, requestPublic } from "./public-http.ts";

export function publicWalkthroughURL(input: string): URL | undefined {
  const url = URL.parse(input);
  // Keep application routes in fragments, but do not accept credential-bearing URLs.
  return url &&
    publicWebURL(url.href) &&
    displayBrowserURL(url.href) === url.href
    ? url
    : undefined;
}

export function messageIncludesWalkthroughURL(message: string, url: URL) {
  for (const match of message.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
    let candidate = match[0];
    for (;;) {
      if (publicWalkthroughURL(candidate)?.href === url.href) return true;
      if (!/[)\]}.,;!?，。；！？、）】》]$/u.test(candidate)) break;
      candidate = candidate.slice(0, -1);
    }
  }
  return false;
}

/** Only admitted requests may leave the browser, through the pinned public HTTP reader. */
export async function denyDirectBrowserTraffic() {
  const server = createServer((_request, response) =>
    response.writeHead(403).end(),
  );
  server.on("connect", (_request, socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    proxy: {
      server: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      bypass: "<-loopback>",
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

export async function routePublicWalkthrough(
  context: BrowserContext,
  input: {
    entry: URL;
    language: string;
    signal: AbortSignal;
    load?: typeof requestPublic;
  },
) {
  const exerciseBudget = 64 * 1024 * 1024;
  const maxBytes = 16 * 1024 * 1024;
  const load = input.load ?? requestPublic;
  const settings = { maxBytes, language: input.language };
  const timeout = () =>
    AbortSignal.any([input.signal, AbortSignal.timeout(24000)]);
  const first = await load(input.entry, timeout(), true, settings);
  const url = publicWalkthroughURL(first.url);
  if (!url) throw Error("网页跳转目标不可公开读取。");
  const canonical = url.href;
  url.hash = input.entry.hash;
  const origin = url.origin;
  let bytes = first.data.length;
  let requests = 0;
  const pending = new Set<Promise<void>>();
  let firstPending = true;
  const blocked = new Set<"write" | "navigation">();
  await context.routeWebSocket("**/*", (socket) => socket.close());
  await context.route("**/*", async (route) => {
    const request = route.request();
    const address = publicWebURL(request.url());
    const method = request.method();
    let mainDocument = request.isNavigationRequest();
    if (mainDocument) {
      try {
        mainDocument = !request.frame().parentFrame();
      } catch {
        /* An unattached document is scoped like a top-level page. */
      }
    }
    if (
      address &&
      method !== "GET" &&
      method !== "HEAD" &&
      address.origin === origin
    )
      blocked.add("write");
    if (mainDocument && address?.origin !== origin) blocked.add("navigation");
    if (
      !address ||
      (method !== "GET" && method !== "HEAD") ||
      (mainDocument && address.origin !== origin) ||
      input.signal.aborted ||
      ++requests > 160
    ) {
      await route.abort();
      return;
    }
    while (pending.size >= 12 && !input.signal.aborted)
      await Promise.race(pending);
    if (input.signal.aborted || bytes >= exerciseBudget) {
      await route.abort().catch(() => {});
      return;
    }
    let release!: () => void;
    const slot = new Promise<void>((resolve) => {
      release = resolve;
    });
    pending.add(slot);
    try {
      const initial =
        firstPending && mainDocument && address.href === canonical;
      if (initial) firstPending = false;
      const response = initial
        ? first
        : await load(address, timeout(), true, {
            ...settings,
            ...(mainDocument && {
              allow: (target: URL) => target.origin === origin,
            }),
          });
      if (!initial) bytes += response.data.length;
      if (input.signal.aborted || bytes > exerciseBudget) {
        await route.abort();
        return;
      }
      await route.fulfill({
        status: response.status,
        headers: response.headers,
        ...(response.type && { contentType: response.type }),
        body:
          method === "HEAD" || [204, 205, 304].includes(response.status)
            ? ""
            : response.data,
      });
    } catch {
      if (mainDocument && !input.signal.aborted) blocked.add("navigation");
      await route.abort().catch(() => {});
    } finally {
      pending.delete(slot);
      release();
    }
  });
  return {
    url: url.href,
    origin,
    blocked,
    settle: async () => {
      const until = Date.now() + 7000;
      // A newly opened menu can load its icons and fonts after the visible assertion passes.
      do {
        await delay(160, undefined, { signal: input.signal });
      } while (pending.size && Date.now() < until);
    },
  };
}
