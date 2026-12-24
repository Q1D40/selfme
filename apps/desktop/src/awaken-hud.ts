import {
  app,
  BrowserWindow,
  ipcMain,
  nativeImage,
  screen,
  type Display,
  type IpcMainEvent,
} from "electron";
import path from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import {
  dockAt,
  dockX,
  type Anchor,
  type OverlayState,
} from "../../studio/src/awaken-overlay.ts";
import type {
  AwakenPhase,
  AwakenDetail,
  AwakenSignal,
} from "../../../packages/contracts/src/awaken.ts";

import type { Point, Area, Workspace } from "../../studio/src/awaken-motion.ts";
import type { DesktopFrame } from "./awaken-decision.ts";
const channel = "selfme:awaken-hud";
const shell =
  '<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><style>body{margin:0;background:transparent;overflow:hidden}</style>';
type Kind = "controls" | "reply";
const anchors: Anchor[] = ["left", "center", "right"];

export class AwakenHud {
  private controls?: BrowserWindow;
  private reply?: BrowserWindow;
  private state?: OverlayState;
  private loaded = new WeakSet<BrowserWindow>();
  private anchor: Anchor = "center";
  private display?: Display;
  private target?: Point;
  private lastLayout = "";
  private front?: Area;
  private paper?: Electron.Rectangle;
  private ignoringReply = true;
  private hiding = false;
  private restoreProtection = false;
  private turn?: number;
  private hidden?: number;
  private writing = false;
  private moving = false;
  private ready?: ReturnType<typeof Promise.withResolvers<boolean>>;
  private readyTimer?: ReturnType<typeof setTimeout>;
  private icon = false;

  private visible = false;
  private timer?: ReturnType<typeof setInterval>;
  private ignore = false;
  private lastText = "";
  private gaze?: OverlayState["gaze"];
  private gazeTimer?: ReturnType<typeof setTimeout>;
  private avoidAnchor?: Anchor;
  get sharedDisplay() {
    if (!this.state || this.moving || !this.display) return;
    return this.display;
  }
  // Follow only an OS-confirmed foreground surface. A pointer crossing a
  // monitor boundary never changes the display or the chosen dock position.
  followDisplay(id: number) {
    if (
      !this.state ||
      this.writing ||
      this.moving ||
      !this.display ||
      !this.controls
    )
      return false;
    const next = screen.getAllDisplays().find((d) => d.id === id);
    if (!next) return false;
    if (this.display.id !== id) this.placeOnDisplay(next);
    return true;
  }
  // Both foreground changes and hardware changes invalidate local pixel
  // positions, including the reply hit area and gaze animation.
  private placeOnDisplay(next: Display) {
    clearTimeout(this.gazeTimer);
    this.target =
      this.avoidAnchor =
      this.gaze =
      this.front =
      this.paper =
        undefined;
    this.lastLayout = "";
    this.display = next;
    this.placeControls();
    this.placeReply();
    this.publish("controls");
    this.hitTest();
    this.publish("reply");
  }
  get enteringText() {
    return this.writing;
  }
  async pupil() {
    const w = this.controls;
    if (!w || w.isDestroyed()) return;
    const b = w.getBounds();
    const p = await w.webContents
      .executeJavaScript(
        `(()=>{const r=document.querySelector(".ao-eye path:last-of-type")?.getBoundingClientRect();return r?.width?[r.x+r.width/2,r.y+r.height/2]:null;})()`,
      )
      .catch(() => null);
    if (w !== this.controls) return;
    return {
      x: Math.round(b.x + (p?.[0] ?? b.width / 2)),
      y: Math.round(b.y + (p?.[1] ?? 42)),
    };
  }
  observe(frame: DesktopFrame) {
    const a = this.display?.workArea,
      box = frame.windowBounds;
    if (!a) return;
    const rect =
      box &&
      (process.platform === "win32" ? screen.screenToDipRect(null, box) : box);
    const front = rect && {
      left: rect.x - a.x,
      top: rect.y - a.y,
      right: rect.x + rect.width - a.x,
      bottom: rect.y + rect.height - a.y,
    };
    const key = JSON.stringify(front ?? null);
    if (key === this.lastLayout) return;
    this.lastLayout = key;
    this.front = front;
    if (this.shouldShow() && this.reply?.isVisible()) this.publish("reply");
  }
  private layout() {
    if (!this.display || !this.controls) return;
    const b = this.controls.getBounds(),
      a = this.display.workArea;
    const p = this.target ?? this.options.avoid?.();
    const f = p ? { x: p.x - a.x, y: p.y - a.y } : undefined;
    const space: Workspace = {
      width: a.width,
      bottom: a.height,
      windows: this.front ? [this.front] : [],
      focus: f,
      protected: f
        ? [{ left: f.x - 94, right: f.x + 94, top: f.y - 45, bottom: f.y + 56 }]
        : [],
    };
    return { eye: { x: b.x + b.width / 2 - a.x, y: b.y + 42 - a.y }, space };
  }
  look(point: { x: number; y: number }) {
    const panel = this.controls;
    if (!this.state || !panel || panel.isDestroyed() || !this.display) return;
    const p =
      process.platform === "win32" ? screen.screenToDipPoint(point) : point;
    const area = this.display.workArea;
    let b = panel.getBounds();
    if (
      !this.writing &&
      !this.moving &&
      p.y >= b.y - 12 &&
      p.y < b.y + b.height + 12 &&
      Math.abs(p.x - b.x - b.width / 2) < 130
    ) {
      this.avoidAnchor = p.x < area.x + area.width / 2 ? "right" : "left";
      this.placeControls();
      b = panel.getBounds();
    }
    this.target = p;
    if (this.shouldShow() && this.reply?.isVisible()) this.publish("reply");
    const dx = p.x - b.x - b.width / 2,
      dy = p.y - b.y - 42,
      len = Math.max(70, Math.hypot(dx, dy));
    this.gaze = { x: dx / len, y: dy / len };
    this.publish("controls");
    clearTimeout(this.gazeTimer);
    this.gazeTimer = setTimeout(() => {
      this.gaze = undefined;
      this.publish("controls");
    }, 1100);
  }
  constructor(
    private readonly studio: BrowserWindow,
    private readonly signal: (value: AwakenSignal) => void,
    private readonly options: {
      file: string;
      icon: string;
      restore: () => void;
      avoid?: () => { x: number; y: number } | undefined;
    },
  ) {
    try {
      const saved = readFileSync(options.file, "utf8") as Anchor;
      if (anchors.includes(saved)) this.anchor = saved;
    } catch {}
    ipcMain.on(channel + "-action", this.action);
    studio.once("closed", () => {
      ipcMain.removeListener(channel + "-action", this.action);
      this.close();
    });
  }
  private action = (event: IpcMainEvent, value: unknown) => {
    if (!this.state || event.senderFrame !== event.sender.mainFrame) return;
    if (event.sender === this.reply?.webContents) {
      if (value === "hideReply") {
        this.hidden = this.turn;
        this.hideReply();
        if (!this.state.detail?.action) this.signal("dismiss");
      } else if (
        value === "stay" ||
        value === "insert" ||
        value === "dismiss" ||
        value === "resume" ||
        value === "recheck"
      )
        this.signal(value);
      else if (value === "replyHidden") {
        if (this.hiding) {
          this.reply.hide();
          this.hiding = false;
          this.paper = undefined;
        }
      } else if (value && typeof value === "object" && "width" in value) {
        const r = value as Electron.Rectangle;
        if ([r.x, r.y, r.width, r.height].every(Number.isFinite)) {
          this.paper =
            r.width > 0 && r.width <= 520 && r.height > 0 && r.height < 540
              ? r
              : undefined;
          this.hitTest();
        }
      }
      return;
    }
    const panel = this.controls;
    if (!panel || event.sender !== panel.webContents) return;
    if (
      value === "stop" ||
      value === "toggleMute" ||
      value === "interrupt" ||
      value === "pause" ||
      value === "resume"
    ) {
      this.signal(value);
      return;
    }
    if (value === "drag" || value === "drop") {
      this.avoidAnchor = undefined;
      this.moving = value === "drag";
      const p = screen.getCursorScreenPoint();
      this.display = screen.getDisplayNearestPoint(p);
      const area = this.display.workArea;
      this.anchor = dockAt(p.x - area.x, area.width);
      this.placeControls();
      if (!this.moving) {
        try {
          writeFileSync(this.options.file, this.anchor);
        } catch {}
        this.placeReply();
        if (this.shouldShow()) this.publish("reply");
      }
      return;
    }
    if (value === "write" || value === "blur") {
      this.writing = value === "write";
      this.placeControls();
      panel.setFocusable(this.writing);
      if (this.writing) {
        panel.focus();
        panel.webContents.send(channel + "-focus");
      }
      return;
    }
    if (!value || typeof value !== "object") return;
    if (
      "type" in value &&
      value.type === "type" &&
      "text" in value &&
      typeof value.text === "string" &&
      value.text.trim() &&
      value.text.length <= 4000
    ) {
      this.signal({ type: "type", text: value.text });
      return;
    }
    if (
      !this.icon &&
      "icon" in value &&
      typeof value.icon === "string" &&
      value.icon.startsWith("data:image/png;base64,") &&
      value.icon.length < 512000
    ) {
      const image = nativeImage.createFromDataURL(value.icon);
      if (image.isEmpty() || image.getSize().width !== 512) return;
      if (process.platform === "darwin") app.dock?.setIcon(image);
      else if (!this.studio.isDestroyed()) this.studio.setIcon(image);
      this.icon = true;
      if (this.visible) this.didShow();
    }
  };
  waitForControls() {
    return this.ready?.promise ?? Promise.resolve(false);
  }
  private didShow() {
    clearTimeout(this.readyTimer);
    this.ready?.resolve(true);
  }
  private refreshDisplay = () => {
    if (!this.state) return;
    const next =
      screen.getAllDisplays().find((d) => d.id === this.display?.id) ??
      screen.getPrimaryDisplay();
    this.placeOnDisplay(next);
  };
  private placeControls() {
    if (!this.controls || !this.display) return;
    const area = this.display.workArea,
      w = Math.min(this.writing ? 436 : 266, area.width);
    const dx = this.moving
      ? Math.max(
          0,
          Math.min(
            area.width - w,
            Math.round(screen.getCursorScreenPoint().x - area.x - w / 2),
          ),
        )
      : dockX(this.avoidAnchor ?? this.anchor, area.width, w);
    this.controls.setBounds({
      width: w,
      height: 134,
      x: area.x + dx,
      y: area.y,
    });
  }
  private placeReply() {
    if (!this.reply || !this.display) return;
    const a = this.display.workArea;
    const b = this.reply.getBounds();
    if (
      b.x !== a.x ||
      b.y !== a.y ||
      b.width !== a.width ||
      b.height !== a.height
    )
      this.reply.setBounds(a);
  }
  private hideReply() {
    if (!this.reply?.isVisible() || this.hiding) return;
    this.hiding = true;
    this.paper = undefined;
    this.hitTest();
    this.reply.webContents.send(channel + "-exit");
  }
  private shouldShow() {
    const d = this.state?.detail;
    return !!(d?.text && (d.action || this.hidden !== d.turn));
  }
  private publish(kind: Kind) {
    const w = this[kind];
    if (!w || !this.loaded.has(w) || !this.state) return;
    w.webContents.send(
      channel,
      kind === "controls" ? { ...this.state, gaze: this.gaze } : this.state,
      Math.max(48, Math.min(324, (this.display?.workArea.height ?? 600) - 269)),
      kind === "reply" ? this.layout() : undefined,
    );
  }
  private create(kind: Kind) {
    const panel = kind === "controls";
    const window = (this[kind] = new BrowserWindow({
      width: panel ? 266 : 526,
      height: panel ? 134 : 142,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      skipTaskbar: true,
      focusable: false,
      alwaysOnTop: true,
      hasShadow: false,
      // An ordinary NSWindow can report "visible" while it is absent
      // from another process's full-screen Space. Keep focus with its owner.
      ...(process.platform === "darwin" ? { type: "panel" } : {}),
      fullscreenable: false,
      minimizable: false,
      maximizable: false,
      webPreferences: {
        preload: path.join(__dirname, "awaken-hud-preload.cjs"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    }));
    window.setContentProtection(true);
    if (!panel) window.setIgnoreMouseEvents(true, { forward: true });
    window.setAlwaysOnTop(true, "screen-saver", panel ? 2 : 1);
    window.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (e) => e.preventDefault());
    const lost = () => {
      if (this[kind] === window) this.signal("lost");
    };
    window.once("closed", lost);
    window.webContents.once("render-process-gone", lost);
    window.webContents.once("unresponsive", lost);
    if (panel) this.placeControls();
    else this.placeReply();
    void window
      .loadURL(
        "data:text/html;charset=utf-8," +
          encodeURIComponent(shell + '<main id="' + kind + '"></main>'),
      )
      .then(() => {
        if (this[kind] !== window || !this.state) return;
        this.loaded.add(window);
        if (panel || this.shouldShow()) this.publish(kind);
        if (panel) {
          this.visible = true;
          if (process.platform === "win32") this.studio.minimize();
          else this.studio.hide();
          window.showInactive();
          this.timer = setInterval(() => this.hitTest(), 42);
          if (this.icon) this.didShow();
        } else if (this.shouldShow()) window.showInactive();
      })
      .catch(lost);
  }
  // Transparent space around the eye must not intercept clicks on the app below.
  private hitTest() {
    const panel = this.controls;
    if (!panel || panel.isDestroyed()) return;
    const p = screen.getCursorScreenPoint(),
      b = panel.getBounds(),
      y = p.y - b.y;
    const ignore =
      !this.writing &&
      !this.moving &&
      (y < 0 ||
        y > 119 ||
        Math.abs(p.x - b.x - b.width / 2) > (y < 79 ? 57 : 119));
    if (this.reply?.isVisible()) {
      const r = this.paper,
        a = this.reply.getBounds();
      const pass =
        !r ||
        this.hiding ||
        p.x < a.x + r.x ||
        p.x >= a.x + r.x + r.width ||
        p.y < a.y + r.y ||
        p.y >= a.y + r.y + r.height;
      if (pass !== this.ignoringReply) {
        this.ignoringReply = pass;
        this.reply.setIgnoreMouseEvents(pass, { forward: true });
      }
    }
    if (ignore === this.ignore) return;
    this.ignore = ignore;
    panel.setIgnoreMouseEvents(ignore, { forward: true });
  }
  set(
    phase: AwakenPhase | null,
    muted: boolean,
    zh: boolean,
    level = 0,
    sharing = false,
    detail?: AwakenDetail,
  ) {
    if (!phase) return this.close();
    if (this.studio.isDestroyed()) return;
    const old = this.state;
    this.state = { phase, muted, zh, level, sharing, detail };
    if (!old?.detail?.working && detail?.working && !detail?.text)
      this.target = undefined;
    if (this.avoidAnchor && !detail?.working && !this.moving) {
      this.avoidAnchor = undefined;
      this.placeControls();
    }
    if (!this.controls) {
      this.ready = Promise.withResolvers<boolean>();
      this.readyTimer = setTimeout(() => this.ready?.resolve(false), 6000);
      this.display = screen.getDisplayMatching(this.studio.getBounds());
      screen.on("display-added", this.refreshDisplay);
      screen.on("display-removed", this.refreshDisplay);
      screen.on("display-metrics-changed", this.refreshDisplay);
      if (process.platform === "win32" && !this.studio.isContentProtected()) {
        this.studio.setContentProtection(true);
        this.restoreProtection = true;
      }
      this.create("controls");
    } else this.publish("controls");
    if (!this.shouldShow()) {
      this.hideReply();
      this.lastText = "";
      return;
    }
    if (
      !detail?.text ||
      (detail.text === this.lastText &&
        detail.turn === this.turn &&
        detail.action === old?.detail?.action)
    )
      return;
    this.turn = detail.turn;
    this.hiding = false;
    this.lastText = detail.text;
    if (!this.reply) this.create("reply");
    else {
      this.placeReply();
      this.publish("reply");
      if (this.loaded.has(this.reply) && !this.reply.isVisible())
        this.reply.showInactive();
    }
  }
  private close() {
    if (!this.state) return;
    clearTimeout(this.readyTimer);
    this.ready?.resolve(false);
    this.ready = undefined;
    clearTimeout(this.gazeTimer);
    this.gaze = undefined;
    this.avoidAnchor = undefined;
    this.state = undefined;
    screen.removeListener("display-added", this.refreshDisplay);
    screen.removeListener("display-removed", this.refreshDisplay);
    screen.removeListener("display-metrics-changed", this.refreshDisplay);
    clearInterval(this.timer);
    for (const kind of ["reply", "controls"] as const) {
      const w = this[kind];
      this[kind] = undefined;
      if (w && !w.isDestroyed()) w.destroy();
    }
    if (this.restoreProtection && !this.studio.isDestroyed())
      this.studio.setContentProtection(false);
    this.restoreProtection = this.hiding = false;
    this.ignoringReply = true;
    this.paper = this.target = this.front = undefined;
    this.lastLayout = "";
    this.turn = this.hidden = undefined;
    this.lastText = "";
    this.ignore = this.writing = this.moving = false;
    if (this.icon) {
      if (process.platform === "darwin") app.dock?.setIcon(this.options.icon);
      else if (!this.studio.isDestroyed())
        this.studio.setIcon(this.options.icon);
      this.icon = false;
    }
    if (this.visible && !this.studio.isDestroyed()) this.options.restore();
    this.visible = false;
  }
}
