import { BrowserWindow, screen } from "electron";

import {
  browserPointerMarkup,
  selfmePointerCSS,
} from "../../studio/src/browser-pointer-visual.ts";

import { setTimeout as wait } from "node:timers/promises";
import type { AwakenAim } from "../../../packages/contracts/src/awaken.ts";
import {
  fullPointer,
  pointerFlight,
  pointerStyle,
  type Point,
  type PointerPose,
} from "../../studio/src/awaken-motion.ts";
const anchor = 54;
const size = 108;

export class AwakenPointerOverlay {
  private window?: BrowserWindow;
  private loading?: Promise<boolean>;
  constructor(private readonly pace = 1) {}
  private stamp?: string;

  private last?: { x: number; y: number };

  // The OS may pin a transparent window below the menu bar. Correct the
  // content offset inside the surface so the pointer tip stays on the target.
  private offset = "";
  private async place(window: BrowserWindow, x: number, y: number) {
    this.last = { x: Math.round(x), y: Math.round(y) };
    const left = this.last.x - anchor,
      top = this.last.y - anchor;
    window.setBounds({ x: left, y: top, width: size, height: size });
    const b = window.getBounds(),
      dx = left - b.x,
      dy = top - b.y;
    if (Math.abs(dx) > anchor || Math.abs(dy) > anchor) return false;
    const offset = dx || dy ? "translate(" + dx + "px," + dy + "px)" : "";
    if (this.offset !== offset) {
      this.offset = offset;
      await window.webContents.executeJavaScript(
        "document.body.style.transform=" + JSON.stringify(offset),
      );
    }
    return true;
  }

  private reduced = false;
  private returning = false;
  private serial = 0;
  private async paint(window: BrowserWindow, pose: PointerPose) {
    const { hot, outline, fill, stroke } = pointerStyle(pose.size, pose.shape);
    const style =
      "left:" +
      (4 - hot) +
      "px;top:" +
      (4 - hot) +
      "px;width:" +
      22 * pose.size +
      "px;height:" +
      24 * pose.size +
      "px";
    // Only the pointer's own local, sandboxed surface receives these SVG values.
    await window.webContents.executeJavaScript(`(()=>{
      const svg=document.querySelector(".selfme-browser-pointer svg");
      if (!svg) return;
      svg.style.cssText=${JSON.stringify(style)};
      const path=svg.querySelector("path");
      path.setAttribute("d",${JSON.stringify(outline)});
      path.style.fill=${JSON.stringify(fill)};
      path.style.strokeOpacity=${stroke};
    })()`);
  }
  feedback() {
    if (!this.window?.isVisible() || this.returning || this.reduced) return;
    void this.window.webContents
      .executeJavaScript(
        `(()=>{
      const el=document.querySelector(".selfme-browser-pointer");if(!el)return;
      el.querySelector(".pointer-click")?.remove();
      const ripple=document.createElement("span");ripple.className="pointer-click";el.append(ripple);
    })()`,
      )
      .catch(() => {});
  }
  async retreat(eye: () => Promise<Point | undefined>) {
    const window = this.window;
    if (!window || !this.last || !this.stamp || this.returning) return;
    if (this.reduced || !window.isVisible()) {
      this.hide();
      return;
    }
    const dest = fullPointer(this.last);
    this.returning = true;
    const ticket = (this.stamp = "return:" + ++this.serial);
    try {
      const pupil = await eye();
      if (!pupil || this.stamp !== ticket) return;
      const begin = performance.now();
      const duration =
        Math.min(
          475,
          245 + Math.hypot(dest.x - pupil.x, dest.y - pupil.y) * 0.145,
        ) * this.pace;
      while (this.stamp === ticket && !window.isDestroyed()) {
        const t = Math.max(0, 1 - (performance.now() - begin) / duration);
        const pose = pointerFlight(pupil, dest, t);
        if (
          !(await this.place(window, pose.x, pose.y)) ||
          this.stamp !== ticket
        )
          break;
        await this.paint(window, pose);
        if (t === 0) break;
        await wait(12);
      }
    } finally {
      if (this.stamp === ticket) this.hide();
    }
  }

  // Load only the local surface alongside the first visual decision.
  // Neither a target nor a visible pointer exists until aim() is called.
  prepare() {
    if (this.window) return;
    try {
      this.create();
    } catch {
      this.close(); // aim() can retry if this optional warm-up failed.
    }
  }

  // Keep a small click-through surface. A full-display transparent overlay
  // can intercept window hit tests and can appear in other apps' captures.
  async aim(target: AwakenAim, valid: () => boolean) {
    const dip = (point: { x: number; y: number }) =>
      process.platform === "win32" ? screen.screenToDipPoint(point) : point;
    const window = this.window ?? this.create(),
      to = dip(target.point);
    const launch = !this.last || this.returning;
    this.returning = false;
    const start = launch ? dip(target.from) : (this.last ?? dip(target.from));
    const stamp = (this.stamp =
      "aim:" + target.sessionId + ":" + ++this.serial);
    const current = () =>
      valid() && this.stamp === stamp && !window.isDestroyed();
    let arrived = false;
    try {
      if (!(await this.loading) || !current()) return false;
      const svg = browserPointerMarkup(
        anchor,
        anchor,
        false,
        false,
        undefined,
        {
          awaken: true,
          continuing: true,
          aiming: true,
        },
      );
      await window.webContents.executeJavaScript(
        "document.body.innerHTML=" + JSON.stringify(svg),
      );
      if (!current()) return false;
      if (launch) {
        this.reduced = await window.webContents.executeJavaScript(
          "matchMedia('(prefers-reduced-motion: reduce)').matches",
        );
        if (!current()) return false;
        if (!this.reduced)
          await this.paint(window, pointerFlight(start, fullPointer(to), 0));
      }
      if (
        !current() ||
        !(await this.place(
          window,
          this.reduced ? to.x : start.x,
          this.reduced ? to.y : start.y,
        )) ||
        !current()
      )
        return false;
      window.showInactive();
      const dx = to.x - start.x,
        dy = to.y - start.y,
        distance = Math.hypot(dx, dy);
      const ms = this.reduced
        ? 0
        : launch
          ? Math.min(500, 275 + distance * 0.15) * this.pace
          : distance < 3
            ? 0
            : Math.min(360, 125 + distance * 0.23) * this.pace;
      const begin = performance.now();
      while (ms > 0) {
        if (!current()) return false;
        const t = Math.min(1, (performance.now() - begin) / ms);
        const ease = t * t * (3 - 2 * t);
        const curve = 4 * ease * (1 - ease) * Math.min(0.047, 16 / distance);
        const pose = launch
          ? pointerFlight(start, fullPointer(to), t)
          : undefined;
        if (
          !(await this.place(
            window,
            pose?.x ?? start.x + dx * ease - dy * curve,
            pose?.y ?? start.y + dy * ease + dx * curve,
          )) ||
          !current()
        )
          return false;
        if (pose) await this.paint(window, pose);
        if (t === 1) break;
        await wait(12);
      }
      if (!current()) return false;
      if (!(await this.place(window, to.x, to.y)) || !current()) return false;
      await wait((target.click ? 96 : 55) * this.pace);
      if (!current() || !window.isVisible()) return false;
      const b = window.getBounds();
      const origin = await window.webContents.executeJavaScript(
        "(()=>{const el=document.querySelector('.selfme-browser-pointer.awaken');if(!el||!el.getClientRects().length)return null;const b=document.body.getBoundingClientRect();return [b.left,b.top]})()",
      );
      arrived =
        current() &&
        !!origin &&
        Math.abs(b.x + origin[0] + anchor - to.x) <= 2 &&
        Math.abs(b.y + origin[1] + anchor - to.y) <= 2;
      return arrived;
    } finally {
      if (this.stamp === stamp && !arrived) this.hide();
    }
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
      // An ordinary NSWindow can report "visible" while it is absent
      // from another process's full-screen Space. Keep focus with its owner.
      ...(process.platform === "darwin" ? { type: "panel" } : {}),
      fullscreenable: false,
      enableLargerThanScreen: true,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    window.setContentProtection(true);
    this.offset = "";
    this.window = window;
    window.setIgnoreMouseEvents(true);
    window.setAlwaysOnTop(true, "screen-saver", 3);
    window.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    const html = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>html,body{padding:0;margin:0;overflow:hidden;background:transparent}${selfmePointerCSS}</style>`;
    window.once("closed", () => {
      if (this.window !== window) return;
      this.window = this.loading = this.stamp = this.last = undefined;
      this.returning = false;
    });
    this.loading = window
      .loadURL(`data:text/html,${encodeURIComponent(html)}`)
      .then(
        () => true,
        () => {
          if (!window.isDestroyed()) window.destroy();
          return false;
        },
      );
    return window;
  }

  hide() {
    this.returning = false;
    if (this.stamp === undefined) return;
    this.stamp = this.last = undefined;
    const window = this.window;
    if (window && !window.isDestroyed()) window.hide();
  }

  close() {
    this.stamp = this.last = undefined;
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
    this.window = undefined;
    this.loading = undefined;
  }
}
