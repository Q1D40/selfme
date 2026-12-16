import {
  WebContentsView,
  session,
  type BrowserWindow,
  type WebContents,
} from "electron";
import type {
  WebPreviewCommand,
  WebPreviewState,
} from "../../../packages/contracts/src/contracts.ts";
import { previewURL, previewBounds } from "./web-preview-policy.ts";

interface Page {
  view: WebContentsView;
  contents: WebContents;
  bounds: { x: number; y: number; width: number; height: number };
  initialURL: string;
  state: WebPreviewState;
  visible: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  documentReady: boolean;
  navigation: {
    url: string;
    committed: boolean;
    previousReady: boolean;
    previousURL: string;
    aborted: boolean;
  } | null;
}

/** Untrusted pages have a separate session and no application preload or IPC. */
export class WebPreviewHost {
  private pages = new Map<string, Page>();
  private closed = false;
  private readonly isolatedSession = session.fromPartition(
    "persist:selfme-web-preview-v1",
  );

  constructor(
    private owner: BrowserWindow,
    private emit: (state: WebPreviewState) => void,
  ) {
    this.isolatedSession.setPermissionRequestHandler(
      (_contents, _permission, callback) => callback(false),
    );
    this.isolatedSession.setPermissionCheckHandler(() => false);
    // Chromium asks for a save destination; preview pages never auto-open downloads.
    this.isolatedSession.on("will-download", (_event, item) =>
      item.setSaveDialogOptions({ title: "保存预览页面下载" }),
    );
    owner.on("closed", () => this.close());
    owner.webContents.on("did-navigate", () => this.closePages());
    owner.webContents.on("render-process-gone", () => this.closePages());
  }

  private update(
    page: Page,
    status: WebPreviewState["status"],
    error?: string,
    url?: string,
  ) {
    if (this.closed || this.pages.get(page.state.id) !== page) return;
    if (page.timer && status !== "loading") {
      clearTimeout(page.timer);
      page.timer = null;
    }
    const currentURL = page.contents.getURL();
    page.state = {
      id: page.state.id,
      url: previewURL(url ?? currentURL) ?? page.state.url,
      status,
      ...(page.state.snapshot ? { snapshot: page.state.snapshot } : {}),
      ...(error ? { error } : {}),
    };
    if (status === "failed") {
      page.documentReady = false;
      page.navigation = null;
    }
    page.view.setVisible(status === "ready" && page.visible);
    this.emit({ ...page.state });
  }

  private startNavigation(page: Page, url: string) {
    if (
      this.closed ||
      this.pages.get(page.state.id) !== page ||
      page.contents.isDestroyed()
    )
      return;
    if (page.timer) clearTimeout(page.timer);
    const navigation = {
      url,
      committed: false,
      previousReady: page.documentReady,
      previousURL: page.contents.getURL(),
      aborted: false,
    };
    page.navigation = navigation;
    this.update(page, "loading", undefined, url);
    page.timer = setTimeout(() => {
      if (page.navigation !== navigation || page.state.status !== "loading")
        return;
      this.update(
        page,
        "failed",
        "页面未能及时载入。可以重新加载，或在浏览器打开。",
        navigation.url,
      );
      page.contents.stop();
    }, 15000);
  }

  private documentLoaded(page: Page) {
    if (!page.navigation?.committed || page.state.status !== "loading") return;
    page.documentReady = true;
    page.navigation = null;
    this.update(page, "ready");
  }

  private layout(
    page: Page,
    bounds: Extract<WebPreviewCommand, { type: "layout" }>["bounds"],
    visible: boolean,
  ) {
    if (page.visible && !visible && page.state.status === "ready") {
      void page.contents
        .capturePage()
        .then((image) => {
          if (
            this.pages.get(page.state.id) === page &&
            !page.visible &&
            !image.isEmpty()
          ) {
            page.state = { ...page.state, snapshot: image.toDataURL() };
            this.emit({ ...page.state });
          }
        })
        .catch(() => {});
    }
    page.visible = visible;
    page.bounds = bounds;
    const [width, height] = this.owner.getContentSize();
    page.view.setBounds(
      previewBounds(
        bounds,
        width,
        height,
        this.owner.webContents.getZoomFactor(),
      ),
    );
    if (visible && page.state.status === "ready") {
      for (const other of this.pages.values())
        if (other !== page) other.view.setVisible(false);
      this.owner.contentView.addChildView(page.view);
      page.view.setVisible(true);
    } else page.view.setVisible(false);
  }

  private create(id: string, url: string): Page {
    const view = new WebContentsView({
      webPreferences: {
        session: this.isolatedSession,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        plugins: false,
      },
    });
    view.setBackgroundColor("#ffffff");
    view.setVisible(false);
    this.owner.contentView.addChildView(view);
    const page: Page = {
      view,
      contents: view.webContents,
      bounds: { x: 0, y: 0, width: 0, height: 0 },
      initialURL: url,
      state: { id, url, status: "loading" },
      visible: false,
      timer: null,
      documentReady: false,
      navigation: null,
    };
    this.pages.set(id, page);
    const contents = view.webContents;
    contents.on("destroyed", () => {
      if (this.pages.get(id) !== page || this.closed) return;
      if (page.timer) {
        clearTimeout(page.timer);
        page.timer = null;
      }
      page.state = {
        ...page.state,
        status: "failed",
        error: "预览页面已关闭，可以重新加载。",
      };
      view.setVisible(false);
      this.emit({ ...page.state });
    });
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-attach-webview", (event) => event.preventDefault());
    contents.on("will-frame-navigate", (event) => {
      if (!previewURL(event.url)) {
        event.preventDefault();
        if (event.isMainFrame)
          this.update(page, "failed", "这个页面地址不能在预览中打开。");
      }
    });
    contents.on("will-redirect", (event) => {
      if (!previewURL(event.url)) {
        event.preventDefault();
        if (event.isMainFrame)
          this.update(page, "failed", "页面跳转到了不支持的地址。");
      }
    });
    // Chromium's generic loading spinner also covers hash/SPA navigation and
    // child frames. Only a new main document owns the blocking loading state.
    contents.on("did-start-navigation", (details) => {
      if (details.isMainFrame && !details.isSameDocument)
        this.startNavigation(page, details.url);
    });
    contents.on("did-redirect-navigation", (details) => {
      if (details.isMainFrame && page.navigation)
        page.navigation.url = details.url;
    });
    // A usable main document must not wait for a slow iframe or other subresource.
    // HTTP/network failures remain failed: only a committed accepted document
    // can enter ready, rather than interpreting every stop-loading as success.
    contents.on("dom-ready", () => this.documentLoaded(page));
    contents.on("did-frame-finish-load", (_event, main) => {
      if (main) this.documentLoaded(page);
    });
    contents.on("did-navigate-in-page", (_event, url, main) => {
      if (main) this.update(page, page.state.status, page.state.error, url);
    });
    const failedNavigation = (code: number, url: string, main: boolean) => {
      if (!main || !page.navigation || page.navigation.url !== url) return;
      if (code === -3) page.navigation.aborted = true;
      else
        this.update(
          page,
          "failed",
          "无法载入页面。请检查地址或本地服务，然后重新加载。",
          url,
        );
    };
    contents.on(
      "did-fail-provisional-load",
      (_event, code, _description, url, main) => {
        failedNavigation(code, url, main);
      },
    );
    contents.on("did-fail-load", (_event, code, _description, url, main) => {
      failedNavigation(code, url, main);
    });
    contents.on("did-navigate", (_event, url, responseCode) => {
      page.documentReady = false;
      if (page.navigation) {
        page.navigation.url = url;
        page.navigation.committed = true;
      }
      if (responseCode >= 400)
        this.update(
          page,
          "failed",
          "预览页面返回错误（" +
            responseCode +
            "）。可以重新加载，或在浏览器打开。",
          url,
        );
      else this.update(page, page.state.status, page.state.error, url);
    });
    contents.on("did-stop-loading", () => {
      if (this.closed || this.pages.get(id) !== page || contents.isDestroyed())
        return;
      const navigation = page.navigation;
      if (!navigation || page.state.status !== "loading") return;
      const retainsDocument = () =>
        !navigation.committed &&
        navigation.previousReady &&
        page.documentReady &&
        contents.getURL() === navigation.previousURL;
      if (!navigation.aborted && !retainsDocument()) return;
      // A superseding navigation may start immediately after the abort. Do not
      // let the cancelled request settle or clear the newer request's timer.
      setImmediate(() => {
        if (
          page.navigation !== navigation ||
          contents.isDestroyed() ||
          contents.isLoadingMainFrame() ||
          page.state.status !== "loading"
        )
          return;
        if (retainsDocument()) {
          page.navigation = null;
          this.update(page, "ready");
        } else this.update(page, "failed", "页面载入已取消，可以重新加载。");
      });
    });
    contents.on("render-process-gone", () =>
      this.update(page, "failed", "预览页面已中断，可以重新加载。"),
    );
    contents.on("will-prevent-unload", (event) => event.preventDefault());
    void contents.loadURL(url).catch((error: Error) => {
      if (
        page.navigation?.url === url &&
        page.state.status === "loading" &&
        !error.message.includes("ERR_ABORTED")
      )
        this.update(
          page,
          "failed",
          "无法载入页面。请检查地址或本地服务，然后重新加载。",
        );
    });
    return page;
  }

  command(command: WebPreviewCommand): WebPreviewState {
    if (this.closed || this.owner.isDestroyed())
      throw new Error("预览窗口已经关闭。");
    if (command.type === "open") {
      const url = previewURL(command.url);
      if (!url) throw new Error("仅支持普通 HTTP 或 HTTPS 网页地址。");
      let page = this.pages.get(command.id);
      if (page && (page.initialURL !== url || page.contents.isDestroyed())) {
        this.destroy(command.id);
        page = undefined;
      }
      page ??= this.create(command.id, url);
      this.layout(page, command.bounds, command.visible);
      return { ...page.state };
    }
    const page = this.pages.get(command.id);
    if (command.type === "close") {
      this.destroy(command.id);
      return { id: command.id, url: page?.state.url ?? "", status: "closed" };
    }
    if (!page) throw new Error("预览标签已经关闭，请重新打开。");
    if (command.type === "layout")
      this.layout(page, command.bounds, command.visible);
    else if (page.contents.isDestroyed()) {
      const { initialURL, bounds, visible } = page;
      const url = previewURL(page.state.url) ?? page.initialURL;
      this.destroy(command.id);
      const restored = this.create(command.id, url);
      restored.initialURL = initialURL;
      this.layout(restored, bounds, visible);
      return { ...restored.state };
    } else {
      this.update(page, "loading");
      page.contents.reload();
    }
    return { ...page.state };
  }

  private destroy(id: string) {
    const page = this.pages.get(id);
    if (!page) return;
    this.pages.delete(id);
    if (page.timer) clearTimeout(page.timer);
    if (!this.owner.isDestroyed())
      this.owner.contentView.removeChildView(page.view);
    if (!page.contents.isDestroyed())
      page.contents.close({ waitForBeforeUnload: false });
  }
  private closePages() {
    for (const id of [...this.pages.keys()]) this.destroy(id);
  }
  close() {
    this.closePages();
    this.closed = true;
  }
}
