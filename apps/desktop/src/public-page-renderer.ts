import { session, WebContentsView } from "electron";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  publicWebURL,
  requestPublic,
} from "../../../packages/engine/src/public-http.ts";
import type { PublicRender } from "../../../packages/engine/src/public-research.ts";
import type { PublicPage } from "../../../packages/engine/src/public-page.ts";

// A transient renderer inside SelfMe. It has no window, preload, user session or
// file access. Both subresources and redirects use the same public GET boundary.
export function createPublicRenderer(
  load: typeof requestPublic = requestPublic,
): PublicRender {
  const partitions: { s: Electron.Session; busy: boolean }[] = [];
  const prefix = "selfme-public-read-" + randomUUID();
  return async (address, outer) => {
    const initial = publicWebURL(address);
    if (!initial) throw Error("网页地址不可公开读取。");
    const lifetime = new AbortController();
    const signal = AbortSignal.any([
      outer,
      lifetime.signal,
      AbortSignal.timeout(11000),
    ]);
    signal.throwIfAborted();
    let slot = partitions.find((entry) => !entry.busy);
    if (!slot) {
      if (partitions.length >= 3) throw Error("网页读取正在进行中。");
      const s = session.fromPartition(prefix + "-" + partitions.length, {
        cache: false,
      });
      s.setPermissionRequestHandler((_web, _p, cb) => cb(false));
      s.setPermissionCheckHandler(() => false);
      s.on("will-download", (e) => e.preventDefault());
      slot = { s, busy: false };
      partitions.push(slot);
    }
    slot.busy = true;
    const { s } = slot;
    let requests = 0,
      bytes = 0,
      documentStatus = 0;
    let pending = 0,
      lastResponse = 0;
    const view = new WebContentsView({
      webPreferences: {
        session: s,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        webviewTag: false,
        backgroundThrottling: false,
        disableDialogs: true,
      },
    });
    const wc = view.webContents;
    wc.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    const stop = () => {
      if (!wc.isDestroyed()) wc.close({ waitForBeforeUnload: false });
    };
    signal.addEventListener("abort", stop, { once: true });
    s.webRequest.onBeforeRequest((req, cb) => {
      const publicGet = req.method === "GET" && !!publicWebURL(req.url);
      cb({
        cancel:
          signal.aborted ||
          !publicGet ||
          !["mainFrame", "script", "stylesheet", "xhr", "other"].includes(
            req.resourceType,
          ),
      });
    });
    const handle = async (req: Request) => {
      const url = publicWebURL(req.url);
      if (
        !url ||
        req.method !== "GET" ||
        signal.aborted ||
        ++requests > 48 ||
        bytes > 10 * 1024 * 1024
      )
        return Response.error();
      pending++;
      try {
        const data = await load(url, signal, false);
        bytes += data.data.length;
        if (bytes > 10 * 1024 * 1024) return Response.error();
        const headers = new Headers(data.headers);
        if (data.type) headers.set("content-type", data.type);
        if (data.type.includes("html"))
          headers.append(
            "content-security-policy",
            "object-src 'none'; frame-src 'none'; worker-src 'none'; form-action 'none'; connect-src https: http:",
          );
        return new Response(
          [204, 205, 304].includes(data.status)
            ? null
            : new Uint8Array(data.data),
          { status: data.status, headers },
        );
      } catch {
        return Response.error();
      } finally {
        pending--;
        lastResponse = Date.now();
      }
    };
    s.protocol.handle("http", handle);
    s.protocol.handle("https", handle);
    wc.on("did-navigate", (_e, _url, code) => {
      documentStatus = code;
    });
    try {
      await wc.loadURL(initial.href);
      let previous = "";
      let unchangedSince = Date.now();
      for (let i = 0; i < 26; i++) {
        signal.throwIfAborted();
        const page: PublicPage = await wc.executeJavaScript(
          "(() => { const main=document.querySelector('main,[role=main]'); const body=main?.innerText?.trim().length>=90?main:document.body; return {title:document.title,text:(body?.innerText||'').trim().slice(0,1000000),links:Array.from(document.links).slice(0,180).map(a=>({url:a.href,title:(a.innerText||a.title||'').trim().slice(0,180)}))} })()",
        );
        if (page.text !== previous) unchangedSince = Date.now();
        if (
          page.text &&
          !/^(?:loading|please wait|加载中|正在加载|请稍候)[.\s…!！]*$/i.test(
            page.text,
          ) &&
          pending === 0 &&
          Date.now() - Math.max(unchangedSince, lastResponse) >= 700
        ) {
          const url = publicWebURL(wc.getURL());
          if (!url || !documentStatus) break;
          page.links = page.links.filter((a) => a.title && publicWebURL(a.url));
          return { ...page, url: url.href, status: documentStatus };
        }
        previous = page.text;
        await delay(250, undefined, { signal });
      }
      throw Error("未取得稳定的网页正文。");
    } finally {
      lifetime.abort();
      stop();
      signal.removeEventListener("abort", stop);
      s.webRequest.onBeforeRequest(null);
      s.protocol.unhandle("http");
      s.protocol.unhandle("https");
      await Promise.all([
        s.clearStorageData(),
        s.clearAuthCache(),
        s.clearCache(),
      ]).then(() => {
        slot.busy = false;
      });
    }
  };
}
