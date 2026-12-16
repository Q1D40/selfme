import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { BrowserWindow, webContents } from "electron";
import { createPublicRenderer } from "../apps/desktop/src/public-page-renderer.ts";
import { PublicResearch } from "../packages/engine/src/public-research.ts";
import type { PublicRequest } from "../packages/engine/src/public-http.ts";

// Exercise the production Chromium session without a window, browser installation or network.
export async function verifyPublicRenderer() {
  const requests: string[] = [];
  const viewIds = () =>
    webContents
      .getAllWebContents()
      .map((view) => view.id)
      .sort();
  const initial = viewIds();
  const windows = BrowserWindow.getAllWindows().length;
  const content =
    "This public notice was delivered by a script in the original page. The gallery closes on Monday.";
  const load: PublicRequest = async (url) => {
    requests.push(url.pathname);
    assert.equal(url.hostname, "notice.example.org");
    const dynamic =
      '<!doctype html><title>Notice</title><main></main><script src="/notice.js"></script>';
    const resources: Record<string, [string, string]> = {
      "/notice": ["text/html", dynamic],
      "/pending": [
        "text/html",
        "<!doctype html><title>Loading</title><script>void 0</script>",
      ],
      "/notice.js": [
        "application/javascript",
        "fetch('/data').then(r=>r.text()).then(text=>document.querySelector('main').textContent=text); fetch('/write',{method:'POST'}).catch(()=>{}); window.open('/popup');",
      ],
      "/data": ["text/plain", content],
    };
    const entry = resources[url.pathname];
    assert.ok(entry, "Unexpected navigation or write: " + url.pathname);
    return {
      url: url.href,
      status: 200,
      type: entry[0],
      data: Buffer.from(entry[1]),
    };
  };
  const render = createPublicRenderer(load);
  const research = new PublicResearch(load, render);
  try {
    const result = await research.call("fixture", () => true, {
      operation: "read",
      url: "https://notice.example.org/notice",
    });
    assert.equal(result.transport, "rendered", JSON.stringify(result));
    assert.equal(result.snapshot, content);
    assert.equal(result.httpStatus, 200);
    assert.ok(requests.includes("/data"));
    assert.ok(!requests.some((p) => p === "/write" || p === "/popup"));
    assert.equal(BrowserWindow.getAllWindows().length, windows);
    const stop = new AbortController();
    const pending = render("https://notice.example.org/pending", stop.signal);
    await delay(120);
    stop.abort();
    await assert.rejects(pending);
    await delay(100);
    assert.deepEqual(
      viewIds(),
      initial,
      "A renderer survived completed or cancelled reading",
    );
    console.log(
      JSON.stringify({
        publicRead: true,
        rendered: true,
        extraWindows: 0,
        viewsReclaimed: true,
      }),
    );
  } finally {
    research.close();
  }
  if (process.env.SELFME_PREVIEW_PUBLIC_LIVE === "1") {
    const live = new PublicResearch(undefined, createPublicRenderer());
    try {
      const rendered = await live.call("dynamic", () => true, {
        operation: "read",
        url: "https://todomvc.com/examples/react/dist/",
        findText: "todos",
      });
      assert.equal(
        rendered.transport,
        "rendered",
        JSON.stringify(rendered).slice(0, 500),
      );
      assert.equal(rendered.matchFound, true);
      const result = await live.call("live", () => true, {
        operation: "read",
        url: "https://zjpc.zjmuseum.com.cn/museum/",
        findText: "孤山",
      });
      console.log(
        JSON.stringify({
          publicMuseum: result.url,
          status: result.status,
          httpStatus: result.httpStatus,
          transport: result.transport,
          matched: result.matchFound,
          publicDynamicPage: rendered.url,
          viewsReclaimed: JSON.stringify(viewIds()) === JSON.stringify(initial),
        }),
      );
      // The public booking site sometimes serves only its login/footer. That is not a source.
      assert.ok(
        result.matchFound === true ||
          (result.sourceKind === "unavailable" &&
            result.status === "restricted"),
        "A login shell must not be credited as the museum's original",
      );
      assert.equal(BrowserWindow.getAllWindows().length, windows);
    } finally {
      live.close();
    }
  }
}
