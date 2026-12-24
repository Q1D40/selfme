import { BrowserWindow, screen } from "electron";
import path from "node:path";
import type { Position } from "./awaken-decision.ts";
import type { Guide } from "./awaken-visual.ts";

// The drawing remains click-through. Only the small dismiss target is interactive.
// It never takes keyboard focus from the app being explained.
export class AwakenGuide {
  constructor(private readonly zh = false) {}
  private panel?: BrowserWindow;
  private timer?: ReturnType<typeof setInterval>;
  private hover = false;
  private interactive = false;
  private checkPointer(
    panel: BrowserWindow,
    button: Electron.Point,
    p = screen.getCursorScreenPoint(),
  ) {
    if (this.panel !== panel || panel.isDestroyed()) return;
    const bounds = panel.getBounds();
    const x = p.x - bounds.x,
      y = p.y - bounds.y;
    const over = x >= 0 && y >= 0 && x < bounds.width && y < bounds.height;
    if (this.hover !== over) {
      this.hover = over;
      panel.webContents.send("selfme:awaken-guide-hover", over);
    }
    const interactive =
      over &&
      x >= button.x &&
      x < button.x + 24 &&
      y >= button.y &&
      y < button.y + 24;
    if (interactive !== this.interactive) {
      this.interactive = interactive;
      panel.setIgnoreMouseEvents(!interactive, { forward: true });
    }
  }
  clear() {
    const panel = this.panel;
    clearInterval(this.timer);
    this.hover = this.interactive = false;
    this.panel = undefined;
    if (panel && !panel.isDestroyed()) panel.destroy();
  }
  async show(mark: Guide, valid: () => boolean) {
    this.clear();
    const dip = (p: Position) =>
      process.platform === "win32" ? screen.screenToDipPoint(p) : p;
    const a = dip(mark.start),
      b = dip(mark.end);
    const pad = 15;
    const x = Math.min(a.x, b.x) - pad,
      y = Math.min(a.y, b.y) - pad;
    const width = Math.abs(a.x - b.x) + pad * 2,
      height = Math.abs(a.y - b.y) + pad * 2;
    if (!valid() || width > 8192 || height > 8192) return false;
    const panel = (this.panel = new BrowserWindow({
      x,
      y,
      width,
      height,
      show: false,
      frame: false,
      transparent: true,
      focusable: false,
      resizable: false,
      hasShadow: false,
      skipTaskbar: true,
      // An ordinary NSWindow can report "visible" while it is absent
      // from another process's full-screen Space. Keep focus with its owner.
      ...(process.platform === "darwin" ? { type: "panel" } : {}),
      fullscreenable: false,
      alwaysOnTop: true,
      enableLargerThanScreen: true,
      webPreferences: {
        preload: path.join(__dirname, "awaken-hud-preload.cjs"),
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
      },
    }));
    panel.setContentProtection(true);
    panel.setIgnoreMouseEvents(true);
    panel.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    panel.setAlwaysOnTop(true, "screen-saver", 2);
    panel.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    panel.webContents.on("will-navigate", (e) => e.preventDefault());
    const r = panel.getBounds();
    const x1 = a.x - r.x,
      y1 = a.y - r.y,
      x2 = b.x - r.x,
      y2 = b.y - r.y;
    const cx = (x1 + x2) / 2,
      cy = (y1 + y2) / 2,
      w = Math.max(14, Math.abs(x2 - x1)),
      h = Math.max(14, Math.abs(y2 - y1));
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const tip = (sign: number) =>
      [
        x2 - 12 * Math.cos(angle + sign * 0.57),
        y2 - 12 * Math.sin(angle + sign * 0.57),
      ].join(" ");
    // All interpolated quantities are numeric. Captions are never HTML.
    const shape =
      mark.kind === "circle"
        ? '<ellipse cx="' +
          cx +
          '" cy="' +
          cy +
          '" rx="' +
          w / 2 +
          '" ry="' +
          h / 2 +
          '"/>'
        : mark.kind === "box"
          ? '<rect x="' +
            (cx - w / 2) +
            '" y="' +
            (cy - h / 2) +
            '" width="' +
            w +
            '" height="' +
            h +
            '" rx="8"/>'
          : '<path d="M' +
            x1 +
            " " +
            y1 +
            "L" +
            x2 +
            " " +
            y2 +
            "M" +
            tip(-1) +
            "L" +
            x2 +
            " " +
            y2 +
            " " +
            tip(1) +
            '"/>';
    const area = screen.getDisplayNearestPoint(a).workArea;
    const button = {
      x: Math.max(0, Math.min(r.width - 26, area.x + area.width - r.x - 26)),
      y: Math.max(2, area.y - r.y + 2),
    };
    const label = this.zh ? "清除标注" : "Clear annotation";
    const close =
      '<main id="guide"><button hidden aria-label="' +
      label +
      '" style="position:fixed;left:' +
      button.x +
      "px;top:" +
      button.y +
      'px;border:1px solid #fff6;border-radius:50%;height:24px;width:24px;padding:0;color:#fff;background:#142320ed;box-shadow:0 2px 5px #0003;cursor:pointer"><svg width="12" height="12" viewBox="0 0 12 12" style="vertical-align:middle"><path d="M2 2L10 10M2 10L10 2" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.7"/></svg></button></main>';
    const html =
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><style>body{margin:0;overflow:hidden}svg{filter:drop-shadow(0 1px 3px #00140e80)}</style><svg width="100%" height="100%" fill="none" stroke-linecap="round" stroke-linejoin="round"><g stroke="#fff" stroke-width="5.5">' +
      shape +
      '</g><g stroke="#008b67" stroke-width="3">' +
      shape +
      "</g></svg>" +
      close;
    panel.webContents.ipc.on("selfme:awaken-guide-clear", (e) => {
      if (
        this.panel === panel &&
        !panel.isDestroyed() &&
        e.senderFrame === panel.webContents.mainFrame
      )
        this.clear();
    });
    panel.once("closed", () => {
      if (this.panel === panel) this.clear();
    });
    await panel
      .loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html))
      .catch(() => {});
    if (!valid() || panel.isDestroyed() || this.panel !== panel) {
      if (this.panel === panel) this.clear();
      return false;
    }
    panel.showInactive();
    this.timer = setInterval(() => this.checkPointer(panel, button), 32);
    return panel.isVisible();
  }
}
