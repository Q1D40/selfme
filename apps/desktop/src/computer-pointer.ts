import { BrowserWindow, screen } from "electron";
import type { ComputerUseView } from "../../../packages/contracts/src/computer-use.ts";
import {
  browserPointerMarkup,
  selfmePointerCSS,
} from "../../studio/src/browser-pointer-visual.ts";

const anchor = 54;
const size = 108;

export class ComputerPointerOverlay {
  private window?: BrowserWindow;
  private loading?: Promise<void>;
  private stamp?: number;

  update(view: ComputerUseView | undefined) {
    const point = view?.session?.state === "active" ? view.pointer : null;
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      this.hide();
      return;
    }
    if (this.stamp === point.at) return;
    const continuing = this.stamp !== undefined;
    this.stamp = point.at;
    const window = this.window ?? this.create();
    const dip =
      process.platform === "win32"
        ? screen.screenToDipPoint({ x: point.x, y: point.y })
        : point;
    void this.loading
      ?.then(async () => {
        if (window.isDestroyed() || this.stamp !== point.at) return;
        window.setBounds({
          x: Math.round(dip.x) - anchor,
          y: Math.round(dip.y) - anchor,
          width: size,
          height: size,
        });
        const svg = browserPointerMarkup(
          anchor,
          anchor,
          point.mode === "click",
          false,
          undefined,
          { continuing },
        );
        await window.webContents.executeJavaScript(
          `document.body.innerHTML = ${JSON.stringify(svg)}`,
        );
        if (this.stamp === point.at) window.showInactive();
      })
      .catch(() => this.hide());
  }

  private create() {
    const window = new BrowserWindow({
      width: size,
      height: size,
      show: false,
      frame: false,
      transparent: true,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      resizable: false,
      alwaysOnTop: true,
      fullscreenable: false,
      enableLargerThanScreen: true,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    this.window = window;
    window.setIgnoreMouseEvents(true);
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    const html = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>html,body{padding:0;margin:0;overflow:hidden;background:transparent}${selfmePointerCSS}</style>`;
    this.loading = window.loadURL(`data:text/html,${encodeURIComponent(html)}`);
    return window;
  }

  hide() {
    if (this.stamp === undefined) return;
    this.stamp = undefined;
    const window = this.window;
    if (window && !window.isDestroyed()) window.hide();
  }

  close() {
    this.stamp = undefined;
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
    this.window = undefined;
    this.loading = undefined;
  }
}
