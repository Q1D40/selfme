import type { ControlQuery, Control } from "./awaken-routes.ts";
import { indicatedFrame } from "./awaken-display.ts";
import { areaKey } from "./awaken-execution.ts";
import { StudioSurface } from "./awaken-studio.ts";
import type { SessionAction } from "./awaken-intent.ts";
import { connectResponses, DesktopPlanner } from "./awaken-planner.ts";
import {
  nativeImage,
  net,
  screen,
  session,
  type BrowserWindow,
} from "electron";
import { AwakenNativeChannel, AwakenNativeError } from "./awaken-native.ts";
import {
  type AwakenFailure,
  type AwakenPreferences,
  type AwakenSignal,
  type AwakenTrace,
} from "../../../packages/contracts/src/awaken.ts";
import { AwakenPointerOverlay } from "./awaken-pointer.ts";
import type { AwakenHud } from "./awaken-hud.ts";
import { AwakenGuide } from "./awaken-guide.ts";
import { AwakenVisual, type VisualInput, type Hit } from "./awaken-visual.ts";
import {
  AccessPrompt,
  decide,
  VisualError,
  type Area,
  type DesktopFrame,
  type Position,
} from "./awaken-decision.ts";

import type { SurfaceOperation, SurfaceRead } from "./awaken-surfaces.ts";
interface NativeVision {
  operation: "visualDisplay" | "visualFrame" | "visualTarget" | "visualInput";
  display: Area;
  follow?: boolean;
  focus?: string;
  stamp?: string;
  action?:
    | { kind: "checkReadings"; owner: string; values: string[] }
    | SurfaceOperation
    | { kind: "inspectSurface" }
    | VisualInput
    | ControlQuery
    | { kind: "windowClosed"; ref: string };
  fence?: string;
}
const failures: Record<string, AwakenFailure> = {
  cancelled: "cancelled",
  disconnected: "uncertain",
  timeout: "uncertain",
  permission: "expired",
  private: "window",
  changed: "obscured",
  focus_changed: "focus",
  intervened: "takeover",
  protected: "access",
  target: "noTarget",
  draft: "unverifiedDraft",
  screen: "video",
  search: "unavailable",
};
export function patchStable(f: DesktopFrame, b: DesktopFrame, p: Position) {
  if (f.width !== b.width || f.height !== b.height) return false;
  if (f.jpeg === b.jpeg) return true;
  const x = Math.round(((p.x - f.bounds.x) * f.width) / f.bounds.width),
    y = Math.round(((p.y - f.bounds.y) * f.height) / f.bounds.height);
  const rect = {
    x: Math.max(0, x - 14),
    y: Math.max(0, y - 14),
    width: Math.min(28, f.width - Math.max(0, x - 14)),
    height: Math.min(28, f.height - Math.max(0, y - 14)),
  };
  const crop = (s: DesktopFrame) =>
    nativeImage
      .createFromBuffer(Buffer.from(s.jpeg, "base64"))
      .crop(rect)
      .toBitmap();
  const a = crop(f),
    z = crop(b);
  if (!a.length || a.length !== z.length) return false;
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (
      Math.abs(a[i] - z[i]) +
        Math.abs(a[i + 1] - z[i + 1]) +
        Math.abs(a[i + 2] - z[i + 2]) >
      108
    )
      changed++;
  }
  return (changed * 4) / a.length < 0.18;
}

// Sample only after an observed click, not on every ambient video frame.
// Ignore blinking carets, hover tint and the small focus ring around an edit field.
export function sceneChanged(f: DesktopFrame, b: DesktopFrame) {
  if (
    f.application !== b.application ||
    f.search !== b.search ||
    f.width !== b.width ||
    f.height !== b.height
  )
    return true;
  if (f.jpeg === b.jpeg) return false;
  const sample = (frame: DesktopFrame) =>
    nativeImage
      .createFromBuffer(Buffer.from(frame.jpeg, "base64"))
      .resize({ width: 112, height: 72, quality: "good" })
      .toBitmap();
  const a = sample(f),
    z = sample(b);
  if (!a.length || a.length !== z.length) return true;
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (
      Math.abs(a[i] - z[i]) +
        Math.abs(a[i + 1] - z[i + 1]) +
        Math.abs(a[i + 2] - z[i + 2]) >
      80
    )
      changed++;
  }
  return (changed * 4) / a.length > 0.012;
}

// A changed JPEG alone is not evidence that input reached its target.
// Compare only the observed window when possible. Ignore the menu bar,
// pointer outside that window, a blinking caret and small compression noise.
export function targetChanged(a: DesktopFrame, b: DesktopFrame) {
  if (
    a.application !== b.application ||
    a.search !== b.search ||
    a.focus !== b.focus ||
    a.width !== b.width ||
    a.height !== b.height ||
    !!a.studio !== !!b.studio
  )
    return true;
  if (a.jpeg === b.jpeg) return false;
  const r = a.windowBounds,
    t = b.windowBounds;
  if (
    !!r !== !!t ||
    (r &&
      t &&
      (r.width !== t.width ||
        r.height !== t.height ||
        r.x !== t.x ||
        r.y !== t.y))
  )
    return true;
  const sx = a.width / a.bounds.width,
    sy = a.height / a.bounds.height;
  const left = r ? Math.max(0, Math.floor((r.x - a.bounds.x) * sx)) : 0;
  const top = r
    ? Math.max(0, Math.floor((r.y - a.bounds.y) * sy))
    : Math.floor(30 * sy);
  const width = Math.min(
    a.width - left,
    r ? Math.floor(r.width * sx) : a.width,
  );
  const height = Math.min(
    a.height - top,
    r ? Math.floor(r.height * sy) : a.height - top,
  );
  if (width <= 0 || height <= 0) return false;
  const sample = (f: DesktopFrame) => {
    const image = nativeImage.createFromBuffer(Buffer.from(f.jpeg, "base64"));
    if (image.isEmpty()) throw new VisualError("video");
    return image.crop({ x: left, y: top, width, height }).toBitmap();
  };
  const first = sample(a),
    last = sample(b);
  if (!first.length || first.length !== last.length) return false;
  let changed = 0,
    xMin = width,
    xMax = 0,
    yMin = height,
    yMax = 0;
  for (let i = 0; i < first.length; i += 4) {
    if (
      Math.abs(first[i] - last[i]) +
        Math.abs(first[i + 1] - last[i + 1]) +
        Math.abs(first[i + 2] - last[i + 2]) <
      105
    )
      continue;
    const x = (i / 4) % width,
      y = Math.floor(i / 4 / width);
    xMin = Math.min(xMin, x);
    xMax = Math.max(xMax, x);
    yMin = Math.min(yMin, y);
    yMax = Math.max(yMax, y);
    if (++changed >= 16 && xMax - xMin >= 3 && yMax - yMin >= 2) return true;
  }
  return false;
}

// The verification sample lives only while this editor is eligible. Store a
// lossless crop rather than retaining the full screen or other UI metadata.
export function editorSample(
  f: DesktopFrame,
  p: Position,
): DesktopFrame | undefined {
  const w = f.windowBounds;
  if (!w) return;
  const sx = f.width / f.bounds.width,
    sy = f.height / f.bounds.height;
  const x = Math.max(0, Math.floor((w.x - f.bounds.x) * sx)),
    y = Math.max(0, Math.floor((Math.max(w.y, p.y - 25) - f.bounds.y) * sy)),
    width = Math.min(f.width, Math.ceil((w.x + w.width - f.bounds.x) * sx)) - x,
    height =
      Math.min(
        f.height,
        Math.ceil((Math.min(w.y + w.height, p.y + 25) - f.bounds.y) * sy),
      ) - y;
  if (width <= 0 || height <= 0) return;
  const src = nativeImage.createFromBuffer(Buffer.from(f.jpeg, "base64"));
  if (src.isEmpty()) return;
  const jpeg = src.crop({ x, y, width, height }).toPNG().toString("base64");
  const bounds = {
    x: f.bounds.x + x / sx,
    y: f.bounds.y + y / sy,
    width: width / sx,
    height: height / sy,
  };
  return {
    bounds,
    windowBounds: bounds,
    jpeg,
    width,
    height,
    focus: f.focus,
    stamp: f.stamp,
    application: f.application,
    search: false,
  };
}

// Read a thin band through the composer. A changing clock, spinner or
// notification elsewhere is not evidence of typing or a valid draft.
function editorChanged(a: DesktopFrame, b: DesktopFrame, p: Position) {
  const w = a.windowBounds;
  if (!w || !b.windowBounds || a.focus !== b.focus) return false;
  const top = Math.max(w.y, p.y - 25),
    bottom = Math.min(w.y + w.height, p.y + 25);
  if (bottom <= top) return false;
  const region = { x: w.x, y: top, width: w.width, height: bottom - top };
  return targetChanged(
    { ...a, windowBounds: region },
    { ...b, windowBounds: region },
  );
}

export function dragChanged(
  a: DesktopFrame,
  b: DesktopFrame,
  from: Position,
  to: Position,
) {
  if (
    a.focus !== b.focus ||
    a.application !== b.application ||
    a.windowRef !== b.windowRef ||
    a.search ||
    b.search
  )
    return false;
  const x = Math.max(a.bounds.x, Math.min(from.x, to.x) - 20);
  const y = Math.max(a.bounds.y, Math.min(from.y, to.y) - 20);
  const region = {
    x,
    y,
    width: Math.max(from.x, to.x) + 20 - x,
    height: Math.max(from.y, to.y) + 20 - y,
  };
  return targetChanged(
    { ...a, windowBounds: region },
    { ...b, windowBounds: region },
  );
}

export function visualDesktop(options: {
  journal?: import("./awaken-development.ts").DevelopmentSession;
  trustedStudio?: () => boolean;
  studio?: BrowserWindow;
  web?: import("./awaken-web.ts").WebNavigator;
  session?: (kind: SessionAction) => boolean;
  hud: AwakenHud;
  executable: string;
  locale: "zh-CN" | "en";
  runId: string;
  preferences?: AwakenPreferences;
  stop: () => void;
  credential: () => Promise<string | null>;
  persistent?: boolean;
  available: () => boolean;
  signal: (s: AwakenSignal) => void;
  trace: (r: Omit<AwakenTrace, "type" | "id">) => void;
}) {
  const { hud, runId, available } = options;
  const native = new AwakenNativeChannel<NativeVision>(
    options.executable,
    options.stop,
  );
  const pointer = new AwakenPointerOverlay(
    options.preferences?.speed === "fast"
      ? 0.55
      : options.preferences?.speed === "deliberate"
        ? 1.65
        : 1,
  );
  const guides = new AwakenGuide(options.locale === "zh-CN");
  const interrupt = () => native.interrupt();
  const win = process.platform === "win32";
  const physicalBounds = (d: Electron.Display) =>
    win ? screen.dipToScreenRect(null, d.bounds) : d.bounds;
  const display = () => {
    const d = hud.sharedDisplay;
    if (!d) throw new VisualError("focus");
    return physicalBounds(d);
  };
  const call = async <T>(
    op: NativeVision["operation"],
    frame?: DesktopFrame,
    action?: NativeVision["action"],
    hit?: Hit,
  ) => {
    if (!available()) throw new VisualError("locked");
    if (op !== "visualFrame" && hud.enteringText)
      throw new VisualError("takeover");
    const bounds = display();
    if (
      frame &&
      (bounds.x !== frame.bounds.x ||
        bounds.y !== frame.bounds.y ||
        bounds.width !== frame.bounds.width ||
        bounds.height !== frame.bounds.height)
    )
      throw new VisualError("focus");
    try {
      return await native.call<T>({
        operation: op,
        display: bounds,
        follow:
          op === "visualFrame" &&
          !!hud.followDisplay &&
          !hud.enteringText &&
          screen.getAllDisplays().length > 1,
        focus: frame?.focus,
        stamp: frame?.stamp,
        action,
        fence: hit?.fence,
      });
    } catch (e) {
      if (e instanceof AwakenNativeError)
        options.journal?.failure(action?.kind ?? op, e.code);
      if (e instanceof AwakenNativeError && e.code === "system_prompt")
        throw new AccessPrompt();
      // Both native adapters use this code only if they could not acquire
      // a search field. A system shortcut may have opened a surface, but
      // neither the query nor any activation could have been submitted.
      if (
        e instanceof AwakenNativeError &&
        e.code === "search" &&
        action?.kind === "search"
      )
        throw new VisualError("unavailable", true);
      // A native rejection is recoverable only when the driver guarantees
      // it happened before *any* input. Other failures may have side effects.
      if (
        e instanceof AwakenNativeError &&
        (e.code === "aim_moved" ||
          e.code === "not_actionable" ||
          (op === "visualInput" &&
            (action?.kind === "returnWindow" || action?.kind === "useTab") &&
            [
              "surface_missing",
              "surface_ineligible",
              "surface_unverified",
              "surface_expired",
              "surface_changed",
              "surface_obscured",
            ].includes(e.code)))
      ) {
        throw new VisualError(
          e.code === "not_actionable" ? "noTarget" : "obscured",
          true,
        );
      }
      throw new VisualError(
        e instanceof AwakenNativeError
          ? (failures[e.code] ?? "window")
          : "video",
      );
    }
  };
  const studio = options.studio
    ? new StudioSurface(
        options.studio,
        () =>
          available() &&
          !hud.enteringText &&
          options.trustedStudio?.() === true,
      )
    : undefined;
  let closed = false;
  const relocate = (area: Area) => {
    if (closed || !hud.sharedDisplay || !available() || hud.enteringText)
      return false;
    const dest = screen
      .getAllDisplays()
      .find((d) => areaKey(physicalBounds(d)) === areaKey(area));
    if (!dest) return false;
    if (dest.id === hud.sharedDisplay.id) return true;
    if (!hud.followDisplay?.(dest.id)) return false;
    pointer.hide();
    guides.clear();
    return true;
  };
  // Normal live observations already route the indicator. During a gap
  // (e.g. a text-only session), ask the OS for just the foreground monitor.
  // Never capture the desktop or start a model request to move an icon.
  let epoch = 0,
    lastFrame = -Infinity,
    polling = false;
  const follow = async () => {
    if (closed || polling || performance.now() - lastFrame < 650) return;
    polling = true;
    const at = epoch;
    try {
      if (
        !hud.sharedDisplay ||
        hud.enteringText ||
        !available() ||
        !hud.followDisplay ||
        screen.getAllDisplays().length < 2
      )
        return;
      const origin = areaKey(display());
      const { foregroundDisplay } = await call<{ foregroundDisplay?: Area }>(
        "visualDisplay",
      );
      if (
        !closed &&
        at === epoch &&
        foregroundDisplay &&
        areaKey(display()) === origin
      )
        relocate(foregroundDisplay);
    } catch {
      // Focus can be transient or the display can be unplugged. Wait for
      // the next reliable observation, never fall back to cursor position.
    } finally {
      polling = false;
    }
  };
  const watcher = setInterval(() => void follow(), 400);
  watcher?.unref();
  const planner = new DesktopPlanner({
    credential: options.credential,
    available,
    direct: async () =>
      !!options.persistent &&
      (await session.defaultSession.resolveProxy(
        "wss://api.openai.com/v1/responses",
      )) === "DIRECT",
    dial: connectResponses,
    http: net.fetch.bind(net) as typeof fetch,
    trace: options.trace,
  });
  return new AwakenVisual(
    {
      platform: win ? "win32" : "darwin",
      available,
      composing: () => hud.enteringText,
      trace: options.trace,
      session: options.session,
      web: options.web,
      async capture(explicit) {
        epoch++;
        if (
          studio?.focused() &&
          options.studio &&
          !hud.enteringText &&
          !relocate(
            physicalBounds(
              screen.getDisplayMatching(options.studio.getContentBounds()),
            ),
          )
        )
          throw new VisualError("focus");
        const base = await indicatedFrame(
          display,
          () => call("visualFrame"),
          relocate,
        );
        lastFrame = performance.now();
        if (studio?.focused()) {
          if (!explicit) throw new VisualError("window");
          const f = await studio.capture(base);
          hud.observe?.(f);
          return f;
        }
        hud.observe?.(base);
        return base;
      },
      resolve: win
        ? undefined
        : async (f, q) => {
            if (f.studio || f.search || studio?.focused()) return;
            const point = await call<Control | null>("visualTarget", f, q);
            return point?.label ? point : undefined;
          },
      checkReadings: async (f, values) =>
        (
          await call<{ values: Array<string | null> }>("visualTarget", f, {
            kind: "checkReadings",
            owner: f.windowRef!,
            values,
          })
        ).values,
      inspectSurface: (f) =>
        call<SurfaceRead>("visualTarget", f, { kind: "inspectSurface" }),
      surfaceInput: (f, a) => call<{ stamp: string }>("visualInput", f, a),
      hit: (f, a) =>
        f.studio && studio ? studio.hit(f, a) : call<Hit>("visualTarget", f, a),
      windowClosed: async (ref) =>
        (
          await call<{ closed: boolean }>("visualTarget", undefined, {
            kind: "windowClosed",
            ref,
          })
        ).closed === true,
      changed: sceneChanged,
      effect: targetChanged,
      dragChanged,
      editorSample,
      editorChanged,
      feedback: () => pointer.feedback(),
      finish: () => {
        void pointer.retreat(() => hud.pupil?.()).catch(() => pointer.hide());
      },
      stable: patchStable,
      async input(f, a, h) {
        if (f.studio && studio) return studio.input(f, a, h);
        if (studio?.focused()) throw new VisualError("focus");
        return await call<{
          stamp: string;
          exited?: boolean;
          verified?: boolean;
        }>("visualInput", f, a, h);
      },
      interrupt,
      guide: (mark, valid) => {
        hud.look(mark.end);
        return guides.show(mark, valid);
      },
      clearGuide: () => guides.clear(),
      warm: (overlap) => planner.prepare(overlap),
      suspend: () => planner.pause(),
      async reviewChoice(c, signal) {
        // A one-off independent request never borrows or retires the
        // primary planner's in-flight response or conversation chain.
        if (!c.reviewChoice || signal.aborted || !available())
          throw new VisualError("cancelled");
        const key = await options.credential();
        if (signal.aborted || !available()) throw new VisualError("cancelled");
        if (!key) throw new VisualError("invalid");
        const review = () =>
          decide(key, c, signal, net.fetch.bind(net) as typeof fetch);
        return options.journal ? options.journal.plan(c, review) : review();
      },
      plan(c, signal) {
        const start = () => planner.plan(c, signal);
        const decision = options.journal
          ? options.journal.plan(c, start)
          : start();
        if (c.frame)
          setImmediate(() => {
            if (!closed && !signal.aborted && available()) pointer.prepare();
          });
        return decision;
      },
      activity(turn, acting, performed, attempted) {
        options.signal({
          type: "activity",
          turn,
          acting,
          performed,
          attempted,
        });
      },
      prepare(point) {
        hud.look(point);
      },
      async aim(point, click, valid) {
        const b = display(),
          pupil = await hud.pupil?.();
        const from = pupil
          ? win
            ? screen.dipToScreenPoint(pupil)
            : pupil
          : { x: Math.round(b.x + b.width / 2), y: b.y + 42 };
        if (!valid()) return false;
        return await pointer.aim(
          { runId, sessionId: runId, point, click, from },
          valid,
        );
      },
      hide: () => pointer.hide(),
      whenClosed: () => native.whenClosed(),
      close() {
        closed = true;
        clearInterval(watcher);
        planner.close();
        guides.clear();
        pointer.close();
        native.close();
      },
    },
    options.locale,
    options.preferences,
  );
}
