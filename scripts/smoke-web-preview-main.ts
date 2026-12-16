import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { app, BrowserWindow, WebContentsView } from "electron";
import { WebPreviewHost } from "../apps/desktop/src/web-preview.ts";
import { verifyPublicRenderer } from "./verify-public-renderer.ts";
import type { WebPreviewState } from "../packages/contracts/src/contracts.ts";

const data = process.env.SELFME_PREVIEW_SMOKE_DATA;
assert.ok(data, "Native preview smoke requires an isolated data directory.");
app.setPath("userData", data);
let win: BrowserWindow | undefined,
  host: WebPreviewHost | undefined,
  server: Server | undefined;
const states: WebPreviewState[] = [],
  checks: string[] = [];
const bounds = { x: 20, y: 80, width: 600, height: 400 };
const latest = (id: string) => states.filter((state) => state.id === id).at(-1);
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function checked(label: string) {
  checks.push(label);
  console.log(JSON.stringify({ phase: label }));
}
async function wait(
  condition: () => boolean | Promise<boolean>,
  label: string,
  timeout = 10000,
) {
  const deadline = Date.now() + timeout;
  while (!(await condition())) {
    if (Date.now() > deadline)
      throw new Error(label + ": " + JSON.stringify(states.slice(-12)));
    await delay(20);
  }
}

void app.whenReady().then(async () => {
  app.dock?.hide();
  try {
    await verifyPublicRenderer();
    if (process.env.SELFME_PREVIEW_PUBLIC_ONLY === "1") {
      app.exit(0);
      return;
    }
    let retryHangs = true,
      mainHangs = true,
      flakyFails = true;
    const html = (path: string) =>
      "<!doctype html><title>Preview " +
      path +
      '</title><input id="draft"><a id="hash" href="#classes">Classes</a>' +
      '<a id="next" href="/next">Next page</a><a id="redirect" href="/redirect">Redirect</a>' +
      "<button id=\"spa\" onclick=\"history.pushState({},'','/spa?panel=1#details');document.title='SPA details'\">SPA</button>" +
      (path === "/with-hanging-frame"
        ? '<iframe src="/hanging-frame"></iframe>'
        : "");
    server = createServer((req, res) => {
      const path = new URL(req.url ?? "/", "http://localhost").pathname;
      if (
        path === "/hanging-frame" ||
        (path === "/retry-while-loading" && retryHangs) ||
        (path === "/hanging-main" && mainHangs)
      )
        return;
      if (path === "/redirect") {
        res.writeHead(302, { Location: "/redirected" });
        res.end();
        return;
      }
      if (path === "/missing") res.statusCode = 404;
      if (path === "/flaky" && flakyFails) res.statusCode = 503;
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(html(path));
    });
    await new Promise<void>((resolve) =>
      server!.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const origin = "http://127.0.0.1:" + address.port;
    win = new BrowserWindow({
      show: false,
      width: 800,
      height: 600,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    await win.loadURL("data:text/html,<h1>Owned preview harness</h1>");
    host = new WebPreviewHost(win, (state) => states.push(state));
    function open(id: string, route: string, visible = false) {
      const before = new Set(win!.contentView.children);
      host!.command({
        type: "open",
        id,
        url: origin + route,
        bounds,
        visible,
      });
      const view = win!.contentView.children.find(
        (value) => value instanceof WebContentsView && !before.has(value),
      );
      assert.ok(view instanceof WebContentsView);
      return view;
    }
    const view = open("a", "/", true),
      contents = view.webContents;
    await wait(() => latest("a")?.status === "ready", "first page load");
    const prefs = (
      contents as typeof contents & {
        getLastWebPreferences(): {
          nodeIntegration?: boolean;
          contextIsolation?: boolean;
          sandbox?: boolean;
          preload?: string;
        };
      }
    ).getLastWebPreferences();
    assert.equal(prefs.nodeIntegration, false);
    assert.equal(prefs.contextIsolation, true);
    assert.equal(prefs.sandbox, true);
    assert.equal(prefs.preload, undefined);
    assert.deepEqual(
      await contents.executeJavaScript(
        "({require:typeof require,bridge:typeof window.selfme})",
      ),
      { require: "undefined", bridge: "undefined" },
    );
    checked("initial document and isolated guest");

    await contents.executeJavaScript(
      'document.querySelector("#draft").value="retained";localStorage.setItem("preview-probe","yes")',
    );
    for (const visible of [false, true, false, true])
      host.command({ type: "layout", id: "a", bounds, visible });
    assert.deepEqual(
      await contents.executeJavaScript(
        '({draft:document.querySelector("#draft").value,stored:localStorage.getItem("preview-probe")})',
      ),
      { draft: "retained", stored: "yes" },
    );
    checked("panel hide/show retains document and storage");

    let mark = states.length;
    await contents.executeJavaScript('document.querySelector("#hash").click()');
    await wait(
      () => latest("a")?.url === origin + "/#classes",
      "hash route URL",
    );
    assert.equal(latest("a")?.status, "ready");
    assert.equal(view.getVisible(), true);
    assert.ok(
      states.slice(mark).every((state) => state.status === "ready"),
      "Hash navigation must not hide a usable document.",
    );
    mark = states.length;
    await contents.executeJavaScript('document.querySelector("#spa").click()');
    await wait(
      () => latest("a")?.url === origin + "/spa?panel=1#details",
      "SPA route URL",
    );
    assert.equal(latest("a")?.status, "ready");
    assert.equal(view.getVisible(), true);
    assert.ok(states.slice(mark).every((state) => state.status === "ready"));
    await contents.executeJavaScript("history.back();true");
    await wait(
      () => latest("a")?.url === origin + "/#classes",
      "same-document history back",
    );
    checked(
      "hash, SPA and history preserve visible ready state and current URL",
    );

    await contents.executeJavaScript('document.querySelector("#next").click()');
    await wait(
      () =>
        latest("a")?.url === origin + "/next" &&
        latest("a")?.status === "ready",
      "ordinary document navigation",
    );
    await contents.executeJavaScript(
      'document.querySelector("#redirect").click()',
    );
    await wait(
      () =>
        latest("a")?.url === origin + "/redirected" &&
        latest("a")?.status === "ready",
      "HTTP redirect navigation",
    );
    checked("ordinary links and HTTP redirects load the new document");

    mark = states.length;
    await contents.executeJavaScript(
      'var child=document.createElement("iframe");child.src="/frame";document.body.append(child);true',
    );
    await wait(
      async () =>
        await contents.executeJavaScript(
          'document.querySelector("iframe").contentDocument?.title === "Preview /frame"',
        ),
      "dynamic child frame load",
    );
    await delay(60);
    assert.ok(
      states.slice(mark).every((state) => state.status === "ready"),
      "Child frame activity must not replace main-document state.",
    );
    assert.equal(view.getVisible(), true);
    await contents.executeJavaScript(
      'document.querySelector("iframe").src="/missing";true',
    );
    await wait(
      async () =>
        await contents.executeJavaScript(
          'document.querySelector("iframe").contentDocument?.title === "Preview /missing"',
        ),
      "child frame HTTP404",
    );
    assert.equal(latest("a")?.status, "ready");
    checked("dynamic iframe does not hide or reload the main page");

    const slow = open("slow-child", "/with-hanging-frame");
    await wait(
      () => latest("slow-child")?.status === "ready",
      "usable main document with hanging child frame",
    );
    assert.equal(slow.webContents.isLoading(), true);
    assert.equal(slow.getVisible(), false);
    mark = states.length;
    await delay(15500);
    assert.equal(latest("slow-child")?.status, "ready");
    assert.ok(
      states
        .slice(mark)
        .filter((state) => state.id === "slow-child")
        .every((state) => state.status === "ready"),
      "A hanging child must not trigger the main-document timeout.",
    );
    host.command({ type: "layout", id: "a", bounds, visible: false });
    host.command({ type: "layout", id: "slow-child", bounds, visible: true });
    assert.equal(slow.getVisible(), true);
    await contents.executeJavaScript(
      'history.pushState({},"","/redirected?hidden=1");true',
    );
    await wait(
      () => latest("a")?.url === origin + "/redirected?hidden=1",
      "hidden tab same-document URL",
    );
    assert.equal(view.getVisible(), false);
    assert.equal(slow.getVisible(), true);
    host.command({ type: "layout", id: "slow-child", bounds, visible: false });
    host.command({ type: "layout", id: "a", bounds, visible: true });
    assert.equal(slow.getVisible(), false);
    assert.equal(view.getVisible(), true);
    checked("hanging child survives old 15-second boundary and tab switching");
    host.command({ type: "close", id: "slow-child" });

    void contents.loadURL(origin + "/hanging-main").catch(() => {});
    await wait(
      () => latest("a")?.status === "loading",
      "cancellable navigation",
    );
    contents.stop();
    await wait(
      () => latest("a")?.status === "ready",
      "cancelled navigation retains prior usable document",
    );
    assert.equal(latest("a")?.url, origin + "/redirected?hidden=1");
    assert.equal(view.getVisible(), true);
    checked(
      "cancelled uncommitted navigation restores the known ready document",
    );

    mark = states.length;
    const retry = open("retry", "/retry-while-loading");
    await wait(
      () => retry.webContents.isLoadingMainFrame(),
      "main document starts pending request",
    );
    retryHangs = false;
    host.command({ type: "reload", id: "retry" });
    await wait(() => latest("retry")?.status === "ready", "reload during load");
    assert.ok(
      !states
        .slice(mark)
        .some((state) => state.id === "retry" && state.status === "failed"),
      "The aborted old request must not fail the superseding reload.",
    );
    checked("reload can replace an in-flight main request");
    host.command({ type: "close", id: "retry" });

    open("timeout", "/hanging-main");
    await wait(
      () => latest("timeout")?.status === "failed",
      "hung main-document timeout",
      18000,
    );
    assert.match(latest("timeout")?.error ?? "", /及时载入/);
    mainHangs = false;
    host.command({ type: "reload", id: "timeout" });
    await wait(
      () => latest("timeout")?.status === "ready",
      "recovery after main timeout",
    );
    checked("a truly hung main document fails and reload recovers");
    host.command({ type: "close", id: "timeout" });

    open("http-error", "/missing");
    await wait(
      () => latest("http-error")?.status === "failed",
      "real HTTP error",
    );
    assert.match(latest("http-error")?.error ?? "", /404/);
    await delay(60);
    assert.equal(
      states.some(
        (state) => state.id === "http-error" && state.status === "ready",
      ),
      false,
    );
    open("flaky", "/flaky");
    await wait(() => latest("flaky")?.status === "failed", "temporary HTTP503");
    assert.match(latest("flaky")?.error ?? "", /503/);
    flakyFails = false;
    host.command({ type: "reload", id: "flaky" });
    await wait(
      () => latest("flaky")?.status === "ready",
      "HTTP error recovery",
    );
    assert.equal(latest("flaky")?.error, undefined);
    checked("HTTP404/503 never become ready; explicit reload can recover");

    let popups = 0;
    app.on("browser-window-created", () => popups++);
    await contents.executeJavaScript('window.open("https://example.com");true');
    await delay(60);
    assert.equal(popups, 0);
    await contents.executeJavaScript('location.href="file:///etc/passwd";true');
    await delay(60);
    assert.match(contents.getURL(), /^http:/);
    host.command({ type: "reload", id: "a" });
    await wait(
      () => latest("a")?.status === "ready",
      "reload after denied address",
    );
    checked("popup and non-web navigation restrictions are preserved");

    const restore = open("restore", "/");
    const destroyedContents = restore.webContents;
    await wait(() => latest("restore")?.status === "ready", "restorable guest");
    await restore.webContents.executeJavaScript(
      'history.pushState({},"","/restored?tab=1#route");true',
    );
    await wait(
      () => latest("restore")?.url === origin + "/restored?tab=1#route",
      "route before guest destruction",
    );
    destroyedContents.close({ waitForBeforeUnload: false });
    await wait(() => destroyedContents.isDestroyed(), "destroyed guest");
    host.command({ type: "reload", id: "restore" });
    await wait(
      () => latest("restore")?.status === "ready",
      "recreated guest loads current route",
    );
    assert.equal(latest("restore")?.url, origin + "/restored?tab=1#route");
    const beforeRepeat = new Set(win.contentView.children);
    const reused = host.command({
      type: "open",
      id: "restore",
      url: origin + "/",
      bounds,
      visible: false,
    });
    assert.equal(reused.status, "ready");
    assert.equal(reused.url, origin + "/restored?tab=1#route");
    assert.ok(
      win.contentView.children.every((value) => beforeRepeat.has(value)),
    );
    checked(
      "destroyed guest recovery preserves current route and stable tab identity",
    );
    host.command({ type: "close", id: "restore" });

    host.command({ type: "close", id: "a" });
    await wait(() => contents.isDestroyed(), "explicit close destroys guest");
    host.command({
      type: "open",
      id: "connection-failure",
      url: "http://127.0.0.1:1/",
      bounds,
      visible: false,
    });
    await wait(
      () => latest("connection-failure")?.status === "failed",
      "connection failure",
    );
    checked("explicit close and unavailable origin remain accurate");
    console.log(JSON.stringify({ nativePreview: true, checks }));
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    host?.close();
    win?.destroy();
    server?.closeAllConnections();
    await new Promise<void>((resolve) =>
      server ? server.close(() => resolve()) : resolve(),
    );
    app.exit(Number(process.exitCode ?? 0));
  }
});
