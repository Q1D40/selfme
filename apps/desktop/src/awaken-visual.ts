import { isDeepStrictEqual } from "node:util";
import {
  beginChoiceReview,
  bindChoice,
  choiceIdentity,
  choiceSurface,
  independentChoice,
  matchesButton,
  sameQuestion,
  verifiedChoice,
} from "./awaken-choice.ts";
import { DraftMemory } from "./awaken-draft.ts";
import {
  areaKey,
  grounded,
  navigationProblem,
  insertionRoute,
  proposalKind,
  applicationQuery,
  canAnchorEditor,
  requestedDelivery,
  RouteHistory,
  sameDestination,
  sameEditorSurface,
  SystemSearch,
  type RouteProblem,
} from "./awaken-execution.ts";
import {
  SurfaceMemory,
  bindReadings,
  followSurface,
  surfaceRoute,
  type SurfaceOperation,
  type SurfaceRead,
} from "./awaken-surfaces.ts";
import { AwakenTask } from "./awaken-task.ts";
import {
  observeBrowser,
  websiteRequest,
  type WebNavigator,
} from "./awaken-web.ts";
import { navigationOnly, presentationControl } from "./awaken-goals.ts";
import {
  MenuSession,
  launcherPresentation,
  launcherEffect,
} from "./awaken-menu.ts";
import {
  bindSeries,
  sameSeriesWindow,
  type PressSeries,
} from "./awaken-series.ts";
import {
  bindFields,
  fieldStep,
  permittedField,
  sameSurface,
  shortcutAllowed,
  keyHitAllowed,
  deliveryReply,
  type FormRoute,
} from "./awaken-keys.ts";
import {
  baseStep,
  bindLauncher,
  inImage,
  landingLabel,
  launcherMatches,
  matchingIcons,
  visibleApp,
  matchesFront,
  plainEntryLabel,
  type Control,
  type ControlQuery,
  type Shortcut,
} from "./awaken-routes.ts";
import {
  inputChange,
  cookieControl,
  quitControl,
  questionSubject,
  isSendControl,
  type SessionAction,
} from "./awaken-intent.ts";
import { setTimeout as delay } from "node:timers/promises";
import {
  bindWindow,
  isWindowKind,
  type BoundWindow,
} from "./awaken-windows.ts";
import {
  operatorOnly,
  privateWindow,
  type AwakenReply,
  type AwakenSpeech,
  type AwakenTrace,
  type AwakenOutcome,
  type AwakenPreferences,
} from "../../../packages/contracts/src/awaken.ts";
import {
  AccessPrompt,
  decisionContext,
  VisualError,
  type Area,
  type DesktopFrame,
  type Context,
  type Decision,
  type Position,
} from "./awaken-decision.ts";

export type Guide = {
  kind: "circle" | "box" | "arrow";
  start: Position;
  end: Position;
};
export type VisualInput = Partial<BoundWindow> & {
  kind:
    | "move"
    | "drag"
    | "window"
    | "hold"
    | "click"
    | "rightClick"
    | "doubleClick"
    | "scroll"
    | "type"
    | "key"
    | "search";
  point?: Position;
  end?: Position;
  text?: string;
  key?: string;
  deltaY?: number;
  // Local only. Native code must match the current editor again before submitting.
  expectedDraft?: string;
  replaceSearch?: true;
  // Internal only. These can never be supplied directly by the planner.
  useReturn?: boolean;
  fieldCheck?: string;
  // Bound to a visible editor and the current window.
  // Re-check the same visible window & control again during native dispatch.
  editorPoint?: Position;
  // Plain Unicode on an anchored custom surface. No paste or Return key.
  documentText?: true;
  verifiedPixels?: boolean;
  dockOwner?: string;
  observeExit?: boolean;
  requireRunning?: boolean;
  focusOnly?: true;
  dropFence?: string;
  selectedLaunch?: string;
  // Assigned only after two readings of the same visible option. Empty for
  // a button in the current window without a separate native modal.
  choiceSurface?: string;
};
export interface Hit {
  fence: string;
  focusRef?: string;
  multiline?: boolean;
  checked?: boolean;
  toggleRef?: string;
  buttonLabels?: string[];
  submenu?: boolean;
  menuPath?: string[];
  ownerRef?: string;
  visual?: boolean;
  matchesDraft?: boolean;
  canReturn?: boolean;
  valueMatches?: boolean;
  findField?: boolean;
  dockOwner?: string;
  aliases?: string[];
  studio?: boolean;
  webButton?: boolean;
  application: string;
  label: string;
  role: string;
  editable: boolean;
  protected: boolean;
  search: boolean;
  launcher: boolean;
}
export interface VisualIO {
  checkReadings?(
    f: DesktopFrame,
    values: string[],
  ): Promise<Array<string | null>>;
  inspectSurface?(f: DesktopFrame): Promise<SurfaceRead>;
  surfaceInput?(
    f: DesktopFrame,
    op: SurfaceOperation,
  ): Promise<{ stamp: string }>;
  platform: "darwin" | "win32";
  capture(studio?: boolean): Promise<DesktopFrame>;
  windowClosed?(ref: string): Promise<boolean>;
  session?(action: SessionAction): boolean;
  web?: WebNavigator;
  finish?(): void;
  feedback?(point: Position): void;
  changed?(before: DesktopFrame, after: DesktopFrame): boolean;
  effect?(before: DesktopFrame, after: DesktopFrame): boolean;
  dragChanged?(
    before: DesktopFrame,
    after: DesktopFrame,
    from: Position,
    to: Position,
  ): boolean;
  editorSample?(frame: DesktopFrame, point: Position): DesktopFrame | undefined;
  editorChanged?(
    before: DesktopFrame,
    after: DesktopFrame,
    point: Position,
  ): boolean;
  resolve?(
    frame: DesktopFrame,
    query: ControlQuery,
  ): Promise<Control | undefined>;
  hit(frame: DesktopFrame, action: VisualInput): Promise<Hit>;
  prepare?(p: Position): void;
  aim(point: Position, click: boolean, valid: () => boolean): Promise<boolean>;
  stable(frame: DesktopFrame, latest: DesktopFrame, point: Position): boolean;
  input(
    frame: DesktopFrame,
    action: VisualInput,
    target: Hit,
  ): Promise<{ stamp: string; exited?: boolean; verified?: boolean }>;
  plan(context: Context, signal: AbortSignal): Promise<Decision>;
  reviewChoice?(context: Context, signal: AbortSignal): Promise<Decision>;
  available(): boolean;
  composing?(): boolean;
  warm?(overlap?: boolean): void;
  suspend?(): void;
  activity(
    turn: string,
    acting: boolean,
    performed?: boolean,
    attempted?: boolean,
  ): void;
  trace(record: Pick<AwakenTrace, "action" | "result" | "ms">): void;
  guide?(mark: Guide, valid: () => boolean): Promise<boolean>;
  clearGuide?(): void;
  interrupt?(): void;
  whenClosed?(): Promise<void>;

  hide(): void;
  close(): void;
}
const cancelled = { ok: false, error: "cancelled" } as const;
type HandOff = Extract<AwakenOutcome, { kind: "handoff" }>["reason"];
type GuardReason = HandOff | "manualClose" | "manualSend" | "manualQuit";
// Only a private step can take the microphone and screen away. A technical
// failure, unfinished edit or unverified submission is not a request to pause.
function blockedStep(reason: GuardReason): AwakenReply {
  switch (reason) {
    case "manualClose":
      return { ok: false, error: "windowClosePending" };
    case "manualQuit":
      return { ok: false, error: "closePending" };
    case "manualSend":
      return { ok: false, error: "unverifiedDraft" };
    default:
      return { ok: true, outcome: { kind: "handoff", reason } };
  }
}
const sleep = (ms: number, signal: AbortSignal) =>
  delay(ms, undefined, { signal });
// Only real control labels are classified for the UI. Planner handoffs
// use protocol codes. Free-form prose cannot grant or deny an operation.
function controlNotice(s: string): GuardReason {
  return /发送|提交|发布|\b(send|submit|publish)\b/i.test(s)
    ? "manualSend"
    : /验证|授权|登录|密码|允许|摄像头|麦克风|sign in|password|login|permission|authorize|camera|microphone|\ballow\b/i.test(
          s,
        )
      ? "manualAccess"
      : /退出|\bquit\b/i.test(s)
        ? "manualQuit"
        : /存储|储存|丢弃|保存|discard|save/i.test(s)
          ? "manualClose"
          : "handoff";
}
function containsPoint(b: Area, p: Position) {
  return (
    p.x >= b.x && p.y >= b.y && p.x < b.x + b.width && p.y < b.y + b.height
  );
}
function sameDisplay(a: Area, b: Area) {
  return (
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
  );
}
export function screenPoint(
  f: DesktopFrame,
  d: Pick<Decision, "x" | "y">,
): Position | undefined {
  if (
    d.x === null ||
    d.y === null ||
    d.x < 0 ||
    d.x >= f.width ||
    d.y < 0 ||
    d.y >= f.height
  )
    return;
  const b = f.bounds;
  return {
    x: b.x + Math.floor(((d.x + 0.5) * b.width) / f.width),
    y: b.y + Math.floor(((d.y + 0.5) * b.height) / f.height),
  };
}
export function visualInput(
  f: DesktopFrame,
  d: Decision,
  anchoredDocument?: Position,
): VisualInput | undefined {
  const { key, deltaY, text } = d;
  if (d.kind === "quitApp") return { kind: "key", key: "QuitApp" };
  if (
    d.kind === "sendChat" &&
    d.x === null &&
    d.y === null &&
    f.editing &&
    !f.search &&
    !f.studio
  )
    return { kind: "key", key: "SubmitDraft", useReturn: true };
  const kind =
    d.kind === "sendChat" || d.kind === "enterApp"
      ? "click"
      : d.kind === "composeChat" || d.kind === "focusAndType"
        ? "type"
        : d.kind;
  if (kind === "search") {
    if (!applicationQuery(text)) return;
    // The planner selected search. A matching launcher may be visible
    // because an earlier attempt on that very icon already failed.
    if (f.search) return;
    return { kind, text };
  }
  if (kind === "type") {
    const documentText =
      !!anchoredDocument &&
      !f.editing &&
      !f.editorRef &&
      !f.search &&
      !f.studio &&
      !f.held &&
      !!f.windowBounds &&
      containsPoint(f.windowBounds, anchoredDocument) &&
      !f.menu?.length &&
      d.kind === "type" &&
      d.intent?.effect === "ordinary" &&
      !d.message &&
      (d.intent.body === "authored" || d.intent.body === "literal") &&
      text.includes("\n");
    if (
      !text ||
      text.length > 500 ||
      /[\x00-\x09\x0b-\x1f\x7f\u2028\u2029]|^\s*(?:javascript|file|data):/im.test(
        text,
      ) ||
      (text.includes("\n") &&
        (d.kind === "composeChat" ||
          !!d.message ||
          !d.intent?.body ||
          d.intent.effect === "send" ||
          (d.kind === "type" && !f.multiline && !documentText)))
    )
      return;
    if (f.search) return; // Only SystemSearch can write here.
    return documentText
      ? { kind, text, documentText: true, editorPoint: anchoredDocument }
      : { kind, text };
  }
  if (kind === "key")
    return key === "KeySequence"
      ? { kind, key, text }
      : key
        ? { kind, key }
        : undefined;
  if (kind === "drag") {
    const point = screenPoint(f, d),
      end = screenPoint(f, { x: d.x2, y: d.y2 });
    if (
      !point ||
      !end ||
      !d.target.trim() ||
      f.search ||
      Math.hypot(end.x - point.x, end.y - point.y) < 3
    )
      return;
    return { kind, point, end };
  }
  if (
    kind !== "move" &&
    kind !== "hold" &&
    kind !== "click" &&
    kind !== "rightClick" &&
    kind !== "doubleClick" &&
    kind !== "scroll"
  )
    return;
  const point = screenPoint(f, d);
  if (!point || !d.target.trim()) return;
  if (
    f.search &&
    f.selectedApp &&
    (kind === "click" || kind === "doubleClick") &&
    f.selectedApp.name.trim().toLowerCase() === d.target.trim().toLowerCase()
  ) {
    const center = screenPoint(f, f.selectedApp);
    if (!center) return;
    return { kind, point: center, selectedLaunch: f.selectedApp.name };
  }
  if (kind === "scroll") return deltaY ? { kind, point, deltaY } : undefined;
  return { kind, point };
}
function entryAllowed(
  intent: Decision["intent"],
  f: DesktopFrame,
  label: string,
) {
  return !!(
    intent?.application &&
    matchesFront(f, intent.application) &&
    (intent.effect === "enter"
      ? plainEntryLabel(label, f)
      : intent.effect === "open" && landingLabel(label, f))
  );
}
function quitHit(
  intent: Decision["intent"],
  menuOwner: Hit | undefined,
  h: Hit,
) {
  const owner = menuOwner?.launcher ? menuOwner.label : h.application;
  if (
    menuOwner &&
    h.application !== menuOwner.application &&
    h.application !== owner &&
    !(menuOwner.launcher && h.dockOwner === owner)
  )
    return false;
  return (
    intent?.effect === "quit" &&
    !!intent.application &&
    launcherMatches(
      { name: owner, aliases: menuOwner?.aliases ?? h.aliases, x: 0, y: 0 },
      intent.application,
    ) &&
    quitControl(owner, h.label, h.role, menuOwner?.aliases ?? h.aliases)
  );
}
const localDragRole =
  /^(?:AX|ControlType\.)?(?:Slider|TextArea|TextField|Edit|Document|ScrollBar)$/iu;
const movableItem =
  /^(?:AX|ControlType\.)?(?:Row|Cell|ListItem|TreeItem|DataItem|Tab|TabItem|TabButton|OutlineItem|Icon)$/iu;
const dropList = /^(?:AX|ControlType\.)?(?:List|Tree|Outline|Table)$/iu;
// A canvas or web view can expose the entire board as one accessible
// element. A local gesture is still scoped to that same foreground surface.
// Never infer cross-surface dragging or releasing over another control.
const canvasRole =
  /^(?:AX(?:WebArea|Canvas|LayoutArea)|ControlType\.(?:Pane|Custom|Group))$/u;
function sameCanvas(f: DesktopFrame, h: Hit, end: Hit, a: VisualInput) {
  return !!(
    f.windowRef &&
    f.windowBounds &&
    canvasRole.test(h.role) &&
    !h.editable &&
    !end.editable &&
    h.visual &&
    end.visual &&
    h.role === end.role &&
    h.fence &&
    h.fence === end.fence &&
    h.application === f.application &&
    h.application === end.application &&
    a.point &&
    a.end &&
    containsPoint(f.windowBounds, a.point) &&
    containsPoint(f.windowBounds, a.end)
  );
}
// Match a control role/label, never the user's command.
const addressControl = (label: string) =>
  /\b(url|address bar|omnibox)\b|网址|地址栏/iu.test(label);

function risky(
  h: Hit,
  a: VisualInput,
  d: Decision,
  intent: Decision["intent"],
  menuOwner: Hit | undefined,
  f: DesktopFrame,
) {
  if (h.protected || (!h.studio && privateWindow(h.application))) return true;
  const cookie = cookieControl(h.label);
  if (intent?.effect === "cookies" || (cookie && a.kind === "click")) {
    if (
      !cookie ||
      !h.webButton ||
      h.visual ||
      h.launcher ||
      h.search ||
      h.editable ||
      h.studio ||
      a.kind !== "click" ||
      d.kind !== "click" ||
      h.application !== f.application ||
      h.label.trim().toLowerCase() !== d.target.trim().toLowerCase()
    )
      return true;
    return cookie === "consent" && intent?.effect !== "cookies";
  }
  if (
    a.kind === "type" &&
    a.text?.includes("\n") &&
    !(
      a.documentText &&
      a.editorPoint &&
      h.visual &&
      h.editable &&
      !f.editing &&
      !h.search &&
      !h.launcher &&
      !h.studio &&
      !d.message &&
      h.application === f.application &&
      d.intent?.effect === "ordinary"
    ) &&
    (!h.multiline ||
      !f.multiline ||
      h.visual ||
      h.search ||
      !!d.message ||
      (!h.studio && !permittedField(h)))
  )
    return true;
  if (a.kind === "window") {
    return (
      !a.windowRef ||
      a.windowRef !== f.windowRef ||
      h.studio ||
      h.search ||
      h.launcher ||
      h.application !== f.application ||
      h.role !== "WindowControl" ||
      h.label !== a.windowOp
    );
  }
  if (
    a.kind === "hold" &&
    (h.launcher || h.search || h.studio || h.application !== f.application)
  )
    return true;
  // StudioSurface independently binds navigation, search, and unsent text edits.
  if (h.studio)
    return (
      !!d.message ||
      intent?.effect === "send" ||
      ["sendChat", "composeChat", "enterApp", "quitApp"].includes(d.kind)
    );
  if (d.kind === "quitApp")
    return h.application !== f.application || !quitHit(intent, undefined, h);
  if (d.kind === "enterApp") {
    return (
      h.application !== f.application ||
      h.launcher ||
      h.search ||
      h.editable ||
      !entryAllowed(intent, f, d.target) ||
      !plainEntryLabel(d.target, f) ||
      !(
        (plainEntryLabel(h.label, f) && /button|link|text/i.test(h.role)) ||
        (h.visual &&
          !h.label &&
          !!a.point &&
          !!f.windowBounds &&
          containsPoint(f.windowBounds, a.point))
      )
    );
  }
  if (a.kind === "search") return false;
  if (
    a.kind === "rightClick" &&
    d.kind === "rightClick" &&
    a.point &&
    !h.label &&
    !h.editable &&
    !h.launcher &&
    !h.search &&
    !h.studio &&
    !f.dialogRef &&
    !f.menu?.length &&
    h.fence &&
    f.windowRef &&
    f.windowBounds &&
    h.application === f.application &&
    containsPoint(f.windowBounds, a.point) &&
    [
      "AXGroup",
      "AXWindow",
      "AXTabGroup",
      "AXToolbar",
      "ControlType.Group",
      "ControlType.Tab",
      "ControlType.Pane",
      "ControlType.ToolBar",
    ].includes(h.role)
  )
    return false;
  if (
    a.kind === "rightClick" &&
    h.launcher &&
    !h.search &&
    h.label &&
    !privateWindow(h.label)
  )
    return false;
  if (a.kind === "key" && a.key === "SubmitDraft")
    return (
      d.kind !== "sendChat" ||
      !h.canReturn ||
      !a.expectedDraft ||
      !h.matchesDraft ||
      !h.editable ||
      h.search ||
      h.launcher
    );
  if (a.kind === "key" && !keyHitAllowed(a, h, f)) return true;
  if (a.kind === "move" || a.kind === "scroll" || a.kind === "key")
    return false;
  if (d.kind === "sendChat") {
    // Sending is distinct from typing. Only a verified conversation, a
    // direct user request and an exact native match can authorize one click.
    return (
      !a.expectedDraft ||
      !h.matchesDraft ||
      h.search ||
      h.launcher ||
      h.editable ||
      !(
        isSendControl(h.label) ||
        (!h.label && h.visual && isSendControl(d.target))
      )
    );
  }
  if (a.kind === "type" || (a.kind === "click" && h.editable)) {
    // Placeholder/help strings often mention the submit shortcut. A field
    // accepting plain text is not its sibling button. Never send Enter here.
    if (!h.editable) return true;
    if (h.search) return a.kind !== "type";
    const label = h.label + " " + d.target;
    return (
      addressControl(label) ||
      /\b(terminal|shell|password|passcode|security code|credit card|card number|api key|one.time code)\b|终端|密码|口令|验证码|银行卡|密钥/i.test(
        label,
      )
    );
  }
  // Screen decisions must also pass an independent on-device hit test.
  // A system search result can launch an application, not a website or shell command.
  if (h.search && a.point && !h.launcher) return true;
  if (h.launcher && (privateWindow(h.label) || h.label.trim() === ""))
    return true;
  if (
    a.kind === "drag" &&
    (h.search ||
      h.launcher ||
      h.application !== f.application ||
      (!localDragRole.test(h.role) &&
        !(
          a.dropFence &&
          (movableItem.test(h.role) ||
            (canvasRole.test(h.role) &&
              h.visual &&
              !h.editable &&
              a.dropFence === h.fence))
        )))
  )
    return true;
  if (
    !h.label &&
    !h.visual &&
    !h.editable &&
    !/closebutton|zoomButton|minimizeButton/i.test(h.role)
  )
    return true;
  if (a.kind === "click" && quitHit(intent, menuOwner, h)) return false;
  if (
    a.kind === "click" &&
    launcherPresentation(h, menuOwner, intent, d.target)
  )
    return false;
  if (
    a.kind === "click" &&
    d.kind === "click" &&
    !h.visual &&
    !h.launcher &&
    !h.search &&
    h.application === f.application &&
    presentationControl(h.role, h.label)
  )
    return false;
  if (
    /强制退出|强行退出|结束进程|注销|登出|退出|\b(quit|exit|end task|log out|force quit)\b/i.test(
      h.label,
    )
  )
    return true;
  const label =
    a.kind === "click" && !h.visual && navigationOnly(h.role, h.label)
      ? h.label
      : (h.label || h.role) + " " + d.target;
  return (
    operatorOnly(
      { kind: "click", ref: "hit" },
      { name: label, role: h.role, editable: h.editable },
    ) ||
    /永久|卸载|关机|抹掉|格式化|移到废纸篓|加入购物车|立刻购买|don.t save|uninstall|shut down|trash|empty bin|install update|sign out/i.test(
      label,
    )
  );
}
// A pending read is deliberately not an active turn. It cannot dispatch
// input, resolve a question, produce a bubble, or modify task history.
interface SpeechPlan {
  turn: string;
  abort: AbortController;
  expires: ReturnType<typeof setTimeout>;
  request?: {
    frame: DesktopFrame;
    context: string;
    result: Promise<Decision>;
  };
}

// Keep the same maximum text budget as four full-size requests. Never
// cut a fragment in the middle or lose the goal after four short phrases.
function interruptedWords(previous: string[] = [], next: string) {
  let remaining = 16_000 - next.length;
  let start = previous.length;
  while (start > 0 && previous[start - 1].length <= remaining) {
    remaining -= previous[--start].length;
  }
  return [...previous.slice(start), next];
}

export class AwakenVisual {
  private surfaces = new SurfaceMemory();
  private speechPlan?: SpeechPlan;
  private active?: {
    id: string;
    abort: AbortController;
    request: string;
    carried?: Context["interrupted"];
    task: AwakenTask;
    context: Context;
    steps: string[];
    unanswered?: Context["pending"];
  };
  private closed = false;
  private suspended = false;
  private previous: string[] = [];
  private readout?: {
    value?: string;
    readings?: Context["readings"];
    expires: number;
  };
  private verification?: {
    request: string;
    taskInputs?: string[];
    pending?: Context["pending"];
    progress?: Context["progressState"];
    uncertain: boolean;
  };
  private preview?: { turn: string; text: string; expires: number };
  private seen = new Set<string>();
  private inFlight?: Promise<DesktopFrame>;
  private flightStarted = 0;
  private pending?: Context["pending"];
  private interrupted?: Context["interrupted"];
  private interruptedUntil = 0;
  private readonly drafts = new DraftMemory();
  private get typed() {
    return this.drafts.current;
  }
  private allowStudio = false;
  private captureStudio = false;
  private lastInsertion?: {
    identity: string;
    stamp: string;
    expires: number;
  };
  private editorIdentity(f?: DesktopFrame) {
    if (
      !f ||
      !f.editing ||
      !f.editorRef ||
      f.search ||
      f.held ||
      !(f.windowRef || f.windowToken)
    )
      return;
    return JSON.stringify([
      f.application,
      f.windowRef ?? f.windowToken,
      f.editorRef,
      areaKey(f.bounds),
    ]);
  }
  private prepared?: {
    until: number;
    frame: Promise<DesktopFrame | undefined>;
  };
  private expirePrepared?: ReturnType<typeof setTimeout>;
  private readonly search = new SystemSearch();

  private guideFocus?: string;
  constructor(
    private io: VisualIO,
    private locale: Context["locale"],
    private prefs?: AwakenPreferences,
  ) {}
  clearGuide() {
    this.guideFocus = undefined;
    this.io.clearGuide?.();
  }
  private async capture(studio: boolean) {
    try {
      return await this.io.capture(studio);
    } catch (e) {
      if (
        !(e instanceof VisualError && e.code === "obscured") ||
        this.closed ||
        this.suspended
      )
        throw e;
      await delay(60);
      if (this.closed || this.suspended || !this.io.available())
        throw new VisualError("cancelled");
      return this.io.capture(studio);
    }
  }
  private async frame(forTask = false) {
    if (this.closed || !this.io.available()) throw new VisualError("locked");
    const studio = forTask && this.allowStudio;
    if (studio !== this.captureStudio) {
      this.captureStudio = studio;
      this.inFlight = undefined;
    }
    if (!this.inFlight) this.flightStarted = performance.now();
    const current = (this.inFlight ??= this.capture(studio));
    try {
      const f = await current;
      if (!this.io.available() || this.closed) throw new VisualError("locked");

      if (this.guideFocus && this.guideFocus !== f?.focus) this.clearGuide();
      if (
        !f?.jpeg ||
        !f.width ||
        !f.height ||
        !f.focus ||
        !f.stamp ||
        !f.bounds?.width ||
        !f.bounds?.height
      )
        throw new VisualError("video");
      if (f.studio ? !studio : privateWindow(f.application))
        throw new VisualError("window");
      return f;
    } finally {
      if (this.inFlight === current) this.inFlight = undefined;
    }
  }
  // Reuse only a fresh ambient frame that belongs to this pending utterance.
  // All input still requires an independent native hit and fresh focus checks.
  prepareTurn(observe = false, speech?: AwakenSpeech) {
    if (this.closed || this.suspended || !this.io.available()) return;
    if (this.active) {
      if (!observe && !speech) this.io.warm?.(true);
      return;
    }
    this.io.warm?.();
    this.discardPrepared();
    if (!observe || this.io.composing?.()) return;
    if (speech) {
      this.prepareSpeech(speech);
      return;
    }
    // frame() may join the Live stream. Measure from the original capture,
    // not from when the speech fragment arrived.
    const frame = this.frame().catch(() => undefined);
    const until = this.flightStarted + 155;
    const remaining = until - performance.now();
    if (remaining <= 0) return;
    this.prepared = { until, frame };
    this.expirePrepared = setTimeout(() => this.discardPrepared(), remaining);
  }
  private discardSpeech() {
    const plan = this.speechPlan;
    if (!plan) return;
    this.speechPlan = undefined;
    clearTimeout(plan.expires);
    if (plan.request)
      this.io.trace({ action: "speechPlan", result: "cancelled" });
    plan.abort.abort();
  }
  private prepareSpeech(speech: AwakenSpeech) {
    if (this.speechPlan?.turn === speech.turn || this.seen.has(speech.turn))
      return;
    this.discardSpeech();
    // A draft or SelfMe view needs the full, committed observation path.
    if (this.allowStudio || this.typed || this.preview) return;
    const abort = new AbortController();
    const plan: SpeechPlan = {
      turn: speech.turn,
      abort,
      expires: setTimeout(() => {
        if (this.speechPlan === plan) this.discardSpeech();
      }, 3500),
    };
    this.speechPlan = plan;
    void this.frame()
      .then(async (frame) => {
        if (
          this.speechPlan !== plan ||
          abort.signal.aborted ||
          this.io.composing?.() ||
          this.closed ||
          this.suspended ||
          !this.io.available() ||
          frame.studio ||
          frame.search ||
          frame.held
        )
          return;
        const context = this.initialContext(
          speech.text,
          true,
          false,
          speech.breaks,
        );
        context.frame = frame;
        context.continuingEditor = this.sameEditor(frame);
        await this.surfaces.prepare(
          context,
          this.io,
          () => this.speechPlan === plan && !abort.signal.aborted,
        );
        if (
          this.speechPlan !== plan ||
          abort.signal.aborted ||
          this.io.composing?.()
        )
          return;
        const request = decisionContext(context);
        this.io.trace({ action: "speechPlan", result: "started" });
        const result = this.io.plan(context, abort.signal);
        // A discarded request can reject without a consumer. Preserve the
        // original promise for a matching turn, including any API error.
        void result.catch(() => {});
        plan.request = { frame: context.frame, context: request, result };
      })
      .catch(() => {
        if (this.speechPlan === plan) this.discardSpeech();
      });
  }
  private takeSpeech(turn: string, spoken: boolean) {
    const plan = this.speechPlan;
    if (
      !spoken ||
      !plan?.request ||
      plan.turn !== turn ||
      this.io.composing?.()
    ) {
      this.discardSpeech();
      return;
    }
    this.speechPlan = undefined;
    clearTimeout(plan.expires);
    return plan;
  }
  private sameEditor(frame?: DesktopFrame) {
    const insertion = this.lastInsertion;
    return (
      !!insertion &&
      !!frame &&
      Date.now() < insertion.expires &&
      insertion.stamp === frame.stamp &&
      insertion.identity === this.editorIdentity(frame)
    );
  }
  private initialContext(
    text: string,
    spoken: boolean,
    recheck: boolean,
    breaks?: number[],
  ): Context {
    const pending = recheck ? this.verification?.pending : this.pending;
    const interrupted =
      !recheck && Date.now() < this.interruptedUntil
        ? this.interrupted
        : undefined;
    const recall =
      !recheck &&
      !interrupted &&
      this.readout &&
      Date.now() < this.readout.expires
        ? this.readout
        : undefined;
    return {
      text,
      spoken,
      speechBreaks: spoken ? breaks : undefined,
      webNavigation: !!this.io.web,
      interrupted,
      recentlySubmitted: this.drafts.recentlySubmitted,
      guidance: this.prefs?.guidance,
      locale: this.locale,
      platform: this.io.platform,
      recheck,
      taskInputs: recheck ? this.verification?.taskInputs : undefined,
      recent: this.previous,
      lastAnswer: recall?.value,
      clarificationReadings: pending ? recall?.readings : interrupted?.readings,
      pending,
      steps: [],
    };
  }
  private discardPrepared() {
    clearTimeout(this.expirePrepared);
    this.prepared = undefined;
  }
  private async firstFrame(
    sample: NonNullable<AwakenVisual["prepared"]>,
    signal: AbortSignal,
  ) {
    const remaining = sample.until - performance.now();
    if (remaining <= 0 || signal.aborted) return;
    const deadline = Promise.withResolvers<undefined>();
    const stop = () => deadline.resolve(undefined);
    const timer = setTimeout(stop, remaining);
    signal.addEventListener("abort", stop, { once: true });
    try {
      const frame = await Promise.race([sample.frame, deadline.promise]);
      if (
        frame &&
        !frame.studio &&
        !frame.held &&
        performance.now() <= sample.until &&
        !this.io.composing?.() &&
        !this.allowStudio
      )
        return frame;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
    }
  }
  async stream(): Promise<AwakenReply> {
    if (this.closed || this.suspended) return cancelled;
    try {
      const { jpeg, application } = await this.frame();
      if (this.closed || this.suspended) return cancelled;
      return { ok: true, png: "data:image/jpeg;base64," + jpeg, application };
    } catch (e) {
      return { ok: false, error: e instanceof VisualError ? e.code : "video" };
    }
  }
  supersede() {
    this.discardSpeech();
    if (this.active) this.cancel(this.active.id, true);
  }
  private retract() {
    if (this.io.finish) this.io.finish();
    else this.io.hide();
  }
  cancel(id?: string, replacing = false) {
    if (!id || id === this.speechPlan?.turn) this.discardSpeech();
    if (id && this.active?.id !== id) return;
    this.discardPrepared();
    this.inFlight = undefined;
    const old = this.active;
    if (old) {
      // A second speech fragment can cancel a decision on an answer.
      // Keep the question until an input was attempted, never replay its work.
      if (replacing && old.unanswered) this.pending = old.unanswered;
      if (replacing) {
        this.interruptedUntil = Date.now() + 30_000;
        // A third utterance may arrive before the second received its
        // first plan. Keep proven progress separate from uninterpreted
        // speech. Reconstructing the old task from raw words can replay it.
        const inherited =
          !old.context.intent &&
          !old.context.progressState &&
          !old.task.lastReceipt &&
          old.carried?.progress;
        const utterances = interruptedWords(
          [
            ...(old.context.taskInputs ?? []),
            ...(old.carried?.utterances ?? []),
          ],
          old.request,
        );
        this.interrupted = {
          utterances,
          inputs: [...(old.carried?.inputs ?? []), ...old.steps].slice(-6),
          progress: inherited || old.context.progressState,
          readings: old.context.readings ?? old.carried?.readings,
          ...(inherited
            ? {
                unplannedTail: Math.min(
                  utterances.length,
                  (old.carried?.unplannedTail ?? 0) + 1,
                ),
              }
            : {}),
          lastDispatch:
            old.task.lastReceipt?.state ?? old.carried?.lastDispatch,
        };
      }
      this.previous = [
        ...this.previous.slice(-3),
        JSON.stringify({
          request: old.request,
          result: replacing
            ? "interrupted; interpret the next user turn in context, never replay dispatched input"
            : "stopped",
          steps: old.steps.slice(-4),
        }),
      ];
      old.abort.abort();
      this.active = undefined;
      this.io.interrupt?.();
    }
    this.clearGuide();
    this.drafts.replaceTurn(replacing);
    if (!replacing) {
      this.verification = undefined;
      this.preview = undefined;
      this.surfaces.clear();
      this.lastInsertion = undefined;
      this.readout = undefined;
      this.pending = undefined;
      this.search.clear();
      this.interrupted = undefined;
      this.allowStudio = false;
      this.retract();
    }
  }
  pause(value: boolean) {
    if (this.closed || this.suspended === value) return;
    this.suspended = value;
    if (value) {
      // Preserve only the one suspended request. No frame, coordinate,
      // unsent external message or previous dispatch permission survives.
      const verification = this.verification;
      this.cancel();
      this.verification = verification;
      this.io.suspend?.();
    } else this.prepareTurn();
  }
  close() {
    this.closed = true;
    this.cancel();
    this.io.close();
    this.previous = [];
    this.seen.clear();
    return this.io.whenClosed?.();
  }
  async run(
    turn: string,
    text: string,
    recheck = false,
    spoken = false,
    breaks?: number[],
    previewTurn?: string,
  ): Promise<AwakenReply> {
    if (this.closed || this.suspended || this.seen.has(turn)) return cancelled;
    if (this.seen.size > 900) return { ok: false, error: "limit" };
    const verification = recheck ? this.verification : undefined;
    if (recheck && !verification) return cancelled;
    this.seen.add(turn);
    const speech = this.takeSpeech(turn, spoken && !recheck);
    const prepared =
      spoken && !recheck && !this.allowStudio && !this.io.composing?.()
        ? this.prepared
        : undefined;
    this.discardPrepared();
    this.supersede();
    this.io.warm?.();
    this.clearGuide();
    if (verification) text = verification.request;
    const context = this.initialContext(text, spoken, recheck, breaks);
    this.verification = undefined;
    if (
      !recheck &&
      this.preview &&
      previewTurn === this.preview.turn &&
      this.preview.expires > Date.now()
    )
      context.preview = this.preview.text;
    this.preview = undefined;
    const task = new AwakenTask(context, turn, verification?.progress);
    if (verification) {
      if (!verification.uncertain)
        context.checkpoint = verification.progress?.goals.findIndex(
          (_, i) => !verification.progress!.verified.includes(i + 1),
        );
    }
    let pending = context.pending;
    const { interrupted, steps } = context;
    this.interrupted = undefined;
    this.pending = undefined;
    this.inFlight = undefined;
    const a = (this.active = {
      id: turn,
      task,
      context,
      request: text,
      carried: interrupted,
      steps,
      unanswered: recheck ? undefined : pending,
      abort: new AbortController(),
    });
    const signal = a.abort.signal;
    const valid = () =>
      !signal.aborted &&
      this.io.available() &&
      !this.closed &&
      this.active === a;
    const check = () => {
      if (!valid()) throw new VisualError("cancelled");
    };
    const keepVerification = () => {
      this.verification = {
        request: text,
        taskInputs: context.taskInputs,
        pending: context.pending,
        progress: context.progressState,
        uncertain:
          task.uncertain || !!context.deliveryCheck || !!context.draftReady,
      };
    };
    const abortSpeech = () => speech?.abort.abort();
    if (speech) signal.addEventListener("abort", abortSpeech, { once: true });
    if (recheck) this.drafts.clear();
    this.readout = undefined;
    let awaiting = false;
    try {
      if (prepared) {
        context.frame = await this.firstFrame(prepared, signal);
        check();
      }
      const result = await this.loop(
        context,
        turn,
        signal,
        valid,
        check,
        task,
        speech,
      );
      // A local shortcut (including a verified exit or a submission receipt)
      // proves its own effect only. It must not finish unrelated goals.
      const r: AwakenReply =
        result.ok &&
        result.outcome?.kind === "done" &&
        (task.uncertain || (task.compound && task.pending))
          ? { ok: false, error: "uncertain" }
          : result;
      check();
      if (r.ok && r.outcome?.kind === "handoff") keepVerification();
      if (r.ok && r.outcome?.kind === "draft")
        this.preview = {
          turn,
          text: r.outcome.text,
          expires: Date.now() + 45000,
        };
      if (r.ok && r.outcome?.kind === "ask") {
        pending = context.pending;
        awaiting = true;
        const words = [
          ...(pending
            ? [pending.request, ...pending.replies]
            : (context.taskInputs ?? [])),
          ...(context.interrupted?.utterances ?? []),
          text,
        ];
        this.pending = {
          request: words[0],
          question:
            context.holdingQuestion && pending
              ? pending.question
              : r.outcome.text,
          subject: context.askedAbout,
          surface:
            context.frame?.dialogRef || context.askedAbout === "choice"
              ? choiceSurface(context.frame)
              : undefined,
          replies: words.slice(1).slice(-8),
          progressState: context.progressState ?? pending?.progressState,
          progress: [...(pending?.progress ?? []), ...steps].slice(-12),
        };
        if (
          context.readings?.length &&
          !context.deliveryCheck &&
          !context.recheck
        )
          this.readout = {
            readings: context.readings,
            expires: Date.now() + 60000,
          };
        this.io.trace({ action: "clarify", result: "started" });
      }
      if (
        r.ok &&
        (r.outcome?.kind === "answer" || r.outcome?.kind === "read") &&
        !context.deliveryCheck &&
        !context.frame?.studio &&
        !context.frame?.search &&
        context.frame &&
        !context.recheck
      ) {
        this.readout = {
          value: r.outcome.text.slice(0, 640),
          expires: Date.now() + 60000,
        };
      }
      const summary = r.ok
        ? r.outcome?.kind === "answer" || r.outcome?.kind === "read"
          ? r.outcome.text.slice(0, 640)
          : r.outcome?.kind
        : r.error;
      this.previous = [
        ...this.previous.slice(-3),
        JSON.stringify({
          request: text,
          result: summary,
          steps: steps.slice(-5),
        }),
      ];
      return r;
    } catch (e) {
      if (!valid()) return cancelled;
      if (e instanceof AccessPrompt) {
        keepVerification();
        return blockedStep("manualAccess");
      }
      const error = e instanceof VisualError ? e.code : "video";
      this.previous = [
        ...this.previous.slice(-3),
        JSON.stringify({
          request: text,
          result: error,
          steps: steps.slice(-5),
        }),
      ];
      return { ok: false, error };
    } finally {
      if (speech) {
        signal.removeEventListener("abort", abortSpeech);
        abortSpeech();
      }
      if (a === this.active) {
        this.active = undefined;
        this.drafts.finishTurn();
        if (!awaiting) this.retract();
      }
    }
  }
  // A click only acknowledges input. The application, first window and
  // welcome button often arrive in three different frames. Do not send a
  // pre-launch screenshot to the planner while waiting for the requested app.
  private async openedWindow(
    first: DesktopFrame | undefined,
    name: string,
    stamp: string,
    signal: AbortSignal,
    check: () => void,
    cold: boolean,
  ) {
    const io = this.io;
    const started = performance.now();
    let frame = first,
      since = 0,
      identity = "",
      observed = false;
    const limit = started + (cold ? 6200 : 4500);
    io.trace({ action: "launchWindow", result: "started" });
    for (;;) {
      check();
      const now = performance.now();
      if (frame && (frame.stamp !== stamp || frame.held || frame.studio))
        throw new VisualError("takeover");
      if (
        frame &&
        !frame.search &&
        frame.windowBounds &&
        matchesFront(frame, name)
      ) {
        const key = JSON.stringify([frame.focus, areaKey(frame.windowBounds)]);
        if (key !== identity) {
          identity = key;
          since = now;
        }
        let inspected = false;
        try {
          const target = await io.resolve?.(frame, {
            kind: "entry",
            name: frame.application,
          });
          check();
          inspected = true;
          if (target && landingLabel(target.label, frame)) {
            io.trace({
              action: "launchWindow",
              result: "accessibility",
              ms: Math.round(performance.now() - started),
            });
            return { frame, target };
          }
        } catch (err) {
          if (!(
            err instanceof VisualError &&
            ["obscured", "focus", "noTarget"].includes(err.code)
          ))
            throw err;
        }
        // An identified window with a focused, addressable editor is
        // already interactive. Keep the longer grace period for launch
        // panels which may still be waiting for a welcome control.
        const interactive =
          frame.windowRef &&
          frame.editing &&
          frame.editorRef &&
          frame.editorBounds;
        if (
          inspected &&
          (now - since >= (interactive ? 185 : cold ? 1000 : 530) ||
            now >= limit)
        ) {
          io.trace({
            action: "launchWindow",
            result: "done",
            ms: Math.round(performance.now() - started),
          });
          return { frame };
        }
      } else {
        identity = "";
        if (!observed)
          io.trace({ action: "launchWindow", result: "stillWaiting" });
        observed = true;
      }
      if (now >= limit) {
        io.trace({
          action: "launchWindow",
          result: "timeout",
          ms: Math.round(now - started),
        });
        throw new VisualError("stillWaiting");
      }
      await sleep(
        identity ? 118 : Math.min(260, 100 + Math.floor((now - started) / 12)),
        signal,
      );
      check();
      this.inFlight = undefined;
      frame = undefined;
      try {
        frame = await this.frame(true);
      } catch (err) {
        if (!(
          err instanceof VisualError &&
          ["obscured", "focus", "video"].includes(err.code)
        ))
          throw err;
      }
    }
  }
  private async loop(
    c: Context,
    turn: string,
    signal: AbortSignal,
    valid: () => boolean,
    check: () => void,
    task: AwakenTask,
    speech?: SpeechPlan,
  ): Promise<AwakenReply> {
    const io = this.io;
    let plannerSignal = signal;
    let initial = speech?.request;
    const menus = new MenuSession();
    let stamp: string | undefined,
      previous: DesktopFrame | undefined,
      lastAction = "",
      repetitions = 0,
      waits = 0,
      stale = 0;
    let verify = false,
      menuOwner: Hit | undefined,
      observeAgain = 0;
    let quitting: string | undefined;
    let needsSubmissionCheck = false;
    let chatSent = false,
      clarified = false,
      reviewedIntent = false;
    let lastMiss: VisualInput | undefined;
    let direct: Shortcut | undefined,
      launcherResamples = 0,
      dockLookup = false;
    let pendingLaunch: Decision | undefined;
    let windowMiss = false;
    let closeFallback: { ref: string; app: string } | undefined;
    // A fresh foreground frame alone cannot prove that a particular window
    // closed. Only observe the original OS surface. Never retry the click.
    const confirmMenuClose = async (ref: string) => {
      let gone = 0;
      if (io.windowClosed) {
        for (let i = 0; i < 10; i++) {
          await sleep(i ? 70 : 45, signal);
          check();
          gone = (await io.windowClosed(ref)) ? gone + 1 : 0;
          check();
          if (gone >= 2) {
            io.trace({ action: "verify", result: "done" });
            return { ok: true, outcome: { kind: "done" } } as const;
          }
        }
      }
      io.trace({ action: "verify", result: "uncertain" });
      return { ok: false, error: "windowClosePending" } as const;
    };
    const completedWindows = new Set<string>();
    const answered = new Set<string>();
    let choiceReplanned = false;
    let pendingClose: { ref: string; app: string } | undefined;
    let lastEditor:
      { point: Position; frame: DesktopFrame; stamp: string } | undefined;
    let raisedEditor:
      | {
          step: Decision;
          ref: string;
          point: Position;
          stamp: string;
          bounds: Area;
        }
      | undefined;
    let pendingComposition:
      | {
          step: Decision;
          point: Position;
          frame: DesktopFrame;
          stamp: string;
          visual: boolean;
        }
      | undefined;
    let needsInsertion = false;
    let entryTried = false,
      entryResampled = false,
      pendingEntry:
        { step: Decision; stamp: string; focus: string } | undefined;
    let warmed = "";
    let searched: string | undefined;
    let finishedSearch = false,
      searchResampled = false;
    let keyboardQuitFallback = false,
      pendingDock: Decision | undefined;
    let transition = c.frame;
    if (transition) io.trace({ action: "observeReady", result: "done" });
    const routes = new RouteHistory();
    // A focusing click is preparatory. The budget for an insertion survives
    // shifted coordinates, changing labels and a second focus proposal.
    let insertionMisses = 0;
    let editorRefreshes = 0;
    const clearedEditors = new Set<string>();
    let deliveryGoal: number | null | undefined;
    let awaitingSubmission = false;
    let rejectedSinceInput = false;
    const rejected = (step: Decision, problem: RouteProblem) => {
      io.trace({ action: "route", result: problem });
      rejectedSinceInput = true;
      if (
        ["type", "focusAndType", "composeChat"].includes(step.kind) &&
        ++insertionMisses >= 3
      ) {
        io.trace({ action: "route", result: "noProgress" });
        return false;
      }
      if (!routes.miss(step, problem)) return false;
      c.attempts = routes.recent;
      c.steps.push(c.attempts.at(-1)!.tryInstead);
      this.inFlight = undefined;
      lastAction = "";
      return true;
    };
    const observe = async (why: string) => {
      if (++observeAgain > 3) throw new VisualError("obscured");
      io.trace({ action: "reobserve", result: "started" });
      this.inFlight = undefined;
      lastAction = "";
      c.steps.push(why);
      await sleep(100 * observeAgain, signal);
      check();
    };
    let previousKind: VisualInput["kind"] | undefined;
    let verifiedGesture = false;
    const pace =
      this.prefs?.speed === "deliberate"
        ? 1.8
        : this.prefs?.speed === "fast"
          ? 0.66
          : 1;
    const waitForDraft = async () => {
      if (!io.composing?.()) return false;
      while (io.composing?.()) {
        await sleep(90, signal);
        check();
      }
      return true;
    };
    const start = Date.now();
    let firstAction = true,
      searchUnavailable = false;
    let nextSeries: PressSeries | undefined;
    let seriesTried = false;
    let form: FormRoute | undefined;
    let formTried = false;
    let finishForm = false;
    let expectStudio = false;
    const opened = new Set<string>();
    let awaitingSite = false;
    // The model declares when a specific state is the complete result.
    // Only an exact tab receipt or a verified entire field can also retire
    // the last remaining goal in a sequence.
    const canVerify = (
      d: Decision,
      effect: "ordinary" | "studio" | "tabs",
      exact = false,
    ) =>
      d.finishOnMatch === true &&
      d.intent?.effect === effect &&
      (!task.compound || (exact && task.lastOutstanding)) &&
      !task.uncertain &&
      !c.recheck &&
      !c.recovery &&
      !c.deliveryCheck &&
      !c.draftReady &&
      !awaitingSubmission &&
      !outstanding &&
      !chatSent;
    const verified = (exact = false) => {
      check();
      if (exact && task.compound && !task.confirmExactResult())
        return { ok: false, error: "uncertain" } as const;
      io.trace({ action: "verify", result: "done" });
      return { ok: true, outcome: { kind: "done" } } as const;
    };
    let keyValue:
      { origin: DesktopFrame; stamp: string; step: Decision } | undefined;
    let avoidKey = false,
      shortcutMisses = 0,
      onlyClicks = false;
    let shortcutInput = false;
    let sentOrigin: DesktopFrame | undefined;
    let awaitingKeyEffect: Decision["key"] = null;
    const inspect = async (f: DesktopFrame, a: VisualInput) => {
      check();
      const hit = await io.hit(f, a);
      check();
      return hit;
    };
    // This read is optional and never authorizes an input. If unavailable,
    // leave verification to the next observation, preserving cancellation.
    const readBack = async (frame: DesktopFrame, probe: VisualInput) => {
      try {
        return await inspect(frame, probe);
      } catch (error) {
        if (!(
          error instanceof VisualError &&
          ["noTarget", "obscured", "focus"].includes(error.code)
        ))
          throw error;
      }
    };
    // Preserve the unexecuted suffix even if a visual change invalidates
    // prediction. A fresh single step may relocate the next control, but a
    // partial sequence is never a successful result or permission to replay.
    let outstanding: PressSeries | undefined;
    for (let n = 0; n < 36 && Date.now() - start < 145000; n++) {
      check();
      io.activity(turn, false);
      // Only a confirmed dispatch can carry the rest into the next iteration.
      let series = nextSeries;
      nextSeries = undefined;
      if (await waitForDraft()) {
        series = undefined;
        if (form || keyValue) return { ok: false, error: "focus" };
        // The HUD may have covered or replaced a target during composition.
        raisedEditor = undefined;
        transition = undefined;
        pendingComposition = undefined;
        pendingEntry = undefined;
        stamp = undefined;
        this.inFlight = undefined;
      }
      try {
        const captureStart = Date.now();
        c.frame = transition ?? (await this.frame(true));
        transition = undefined;
        check();
        await this.surfaces.prepare(c, io, valid);
        io.trace({
          action: "capture",
          result: "done",
          ms: Date.now() - captureStart,
        });
      } catch (e) {
        if (e instanceof AccessPrompt) return blockedStep("manualAccess");
        if (e instanceof VisualError && ["locked", "expired"].includes(e.code))
          throw e;
        if (
          e instanceof VisualError &&
          ["obscured", "focus", "video"].includes(e.code) &&
          observeAgain < 2
        ) {
          await observe(
            "Screen changed while observing. Check the current screen.",
          );
          continue;
        }
        if (previous) throw e;
        c.frame = undefined;
      }
      check();
      const f = c.frame;
      if (f && !f.studio && this.allowStudio) {
        if (
          c.steps.includes("SelfMe requested") &&
          !previous &&
          observeAgain < 3
        ) {
          await observe(
            "Wait for the SelfMe workspace to become visible. Do not act on the previous app.",
          );
          continue;
        }
        this.allowStudio = false;
      }
      if (pendingClose) {
        if (
          !f?.dialogRef ||
          f.application !== pendingClose.app ||
          f.stamp !== stamp
        )
          return { ok: false, error: "windowClosePending" };
        closeFallback = pendingClose;
        pendingClose = undefined;
        c.steps.push(
          "The close action opened a dialog. Do not close a second time. Read the actual prompt, carry out an already specified choice, otherwise ask only for the missing decision.",
        );
      }
      task.observe(f, io.effect);
      if (
        c.deliveryCheck &&
        (!f ||
          !sentOrigin ||
          f.application !== sentOrigin.application ||
          (f.windowRef ?? f.windowToken) !==
            (sentOrigin.windowRef ?? sentOrigin.windowToken) ||
          f.search ||
          f.studio)
      )
        return { ok: false, error: "uncertain" };
      if (f?.held) {
        await observe("Wait for user input to settle.");
        continue;
      }
      if (expectStudio) {
        expectStudio = false;
        if (f?.studio && !f.search) return verified();
      }
      if (f && previous && stamp && stamp !== f.stamp) {
        const change = inputChange({ ...previous, stamp }, f);
        if (
          change === "input" ||
          (change === "changed" && (io.changed?.(previous, f) ?? true))
        )
          return { ok: false, error: "takeover" };
        stamp = f.stamp;
        c.steps.push(
          "Focus may have changed. Check the current result before proceeding.",
        );
      }
      if (
        f &&
        previous &&
        !sameDisplay(f.bounds, previous.bounds) &&
        !f.studio &&
        !previous.studio
      ) {
        if (
          pendingComposition ||
          awaitingSubmission ||
          c.deliveryCheck ||
          form ||
          keyValue
        ) {
          return { ok: false, error: "focus" };
        }
        // Only reconsider from a fresh observation. Coordinates, menu
        // owners and focus from the other display must never be reused.
        lastEditor = undefined;
        menuOwner = undefined;
        pendingEntry = undefined;
        this.drafts.clear();
        this.clearGuide();
        c.steps.push(
          "The active display changed. Inspect this new view; all previous coordinates are invalid. Do not repeat completed actions.",
        );
      }
      c.continuingEditor = this.sameEditor(f);
      if (!c.continuingEditor) this.lastInsertion = undefined;
      const memory = this.drafts.observe(io, f);
      if (awaitingSubmission && !chatSent && !memory) {
        io.trace({ action: "recipient", result: "rejected" });
        return { ok: false, error: "unverifiedDraft" };
      }
      c.draftReady = !!memory?.message && !chatSent && !c.recheck;
      c.draftFromEarlierTurn = c.draftReady && !awaitingSubmission && !previous;
      c.checkVisibleDraft = !!memory?.visual && c.draftReady;
      c.requireSendButton =
        c.draftReady &&
        (onlyClicks || !!c.intent?.pointerOnly || c.checkVisibleDraft);
      let local: Decision | undefined;
      c.ownedSearch = this.search.observe(f);
      if (series) {
        const b = series.remaining[0];
        if (
          f &&
          b &&
          !local &&
          !c.recovery &&
          sameSeriesWindow(series.origin, f) &&
          stamp === f.stamp &&
          io.stable(series.origin, f, b.point) &&
          previous &&
          (io.effect?.(previous, f) ?? previous.jpeg !== f.jpeg)
        ) {
          local = b.step;
        } else {
          io.trace({ action: "actionGroup", result: "stale" });
          series = undefined;
          c.steps.push(
            "The display, window or previous effect could not be confirmed. Discard the remaining group. Check the latest screen and prior clicks. Never replay earlier inputs.",
          );
        }
      }
      let editingAnchor: Position | undefined;
      let expectedEditor: Position | undefined;
      // Only a model-requested normal quit can be completed by a bound
      // native menu. Do not parse the original utterance a second time.
      if (
        !local &&
        f &&
        menuOwner?.launcher &&
        direct?.purpose === "dock" &&
        !dockLookup &&
        c.intent?.effect === "quit"
      ) {
        dockLookup = true;
        const matches = f.menu?.filter(
          (row) =>
            row.owner === menuOwner?.label &&
            !row.submenu &&
            quitControl(row.owner, row.label, "AXMenuItem", menuOwner?.aliases),
        );
        if (matches?.length === 1)
          local = baseStep("click", matches[0].label, matches[0]);
      }
      if (
        pendingEntry &&
        f &&
        !entryTried &&
        pendingEntry.focus === f.focus &&
        pendingEntry.stamp === f.stamp
      ) {
        direct = {
          step: pendingEntry.step,
          name: f.application,
          purpose: "entry",
        };
        local = pendingEntry.step;
      }
      pendingEntry = undefined;
      if (
        pendingDock &&
        f &&
        previous === undefined &&
        !f.studio &&
        !f.search &&
        direct?.purpose === "dock" &&
        direct.name === pendingDock.target
      ) {
        const icon = visibleApp(f, pendingDock.target, "running");
        pendingDock = undefined;
        if (icon?.running) local = baseStep("rightClick", icon.name, icon);
      } else pendingDock = undefined;
      // Accept only the selected application in *our* search, never a
      // highlighted document or a query suggested by another application.
      if (
        !local &&
        f?.search &&
        !f.studio &&
        !f.held &&
        searched &&
        !finishedSearch &&
        this.search.owns(f) &&
        f.selectedApp &&
        launcherMatches(f.selectedApp, searched) &&
        !privateWindow(f.selectedApp.name) &&
        !c.pending &&
        !c.recheck &&
        !c.recovery
      ) {
        local = baseStep("doubleClick", f.selectedApp.name, f.selectedApp);
        finishedSearch = true;
        io.trace({ action: "sequence", result: "confirmed" });
      }
      if (pendingLaunch && f && !local && !c.recheck) {
        direct = bindLauncher(pendingLaunch, f);
        local = direct?.step;
        pendingLaunch = undefined;
      }
      if (pendingComposition) {
        const p = pendingComposition;
        pendingComposition = undefined;
        if (
          f &&
          (f.focus === p.frame.focus ||
            (f.windowToken &&
              f.windowToken === p.frame.windowToken &&
              f.editing &&
              f.editorBounds &&
              containsPoint(f.editorBounds, p.point))) &&
          f.application === p.frame.application &&
          f.stamp === p.stamp &&
          !!f.studio === !!p.frame.studio &&
          (!f.studio || f.windowToken === p.frame.windowToken) &&
          !f.search &&
          sameDisplay(f.bounds, p.frame.bounds)
        ) {
          // Both standard and custom editors use a single focus-to-insert
          // transition. A point is only a hint; the OS checks the recent
          // click, window, protected input state and actual surface.
          if (
            f.editing &&
            f.editorBounds &&
            containsPoint(f.editorBounds, p.point)
          ) {
            expectedEditor = p.point;
          } else if (p.visual && !f.editing && sameEditorSurface(p, f)) {
            editingAnchor = p.point;
          } else if (f.editing && !f.editorBounds && sameEditorSurface(p, f)) {
            // A custom editor can expose a writable descendant only after
            // focusing, without reporting that descendant's rectangle.
            editingAnchor = p.point;
          } else {
            return { ok: false, error: "focus" };
          }
          local = { ...p.step, kind: "type" };
          io.trace({ action: "sequence", result: "confirmed" });
        } else if (p.step.kind === "focusAndType") {
          return { ok: false, error: "focus" };
        }
      }
      if (form) {
        if (!f) return { ok: false, error: "focus" };
        const step = await fieldStep(form, f, (a) => inspect(f, a));
        if (!step) return { ok: false, error: "focus" };
        if (step === "finished") {
          form = undefined;
          io.trace({ action: "fieldSequence", result: "done" });
          if (finishForm) return verified();
          c.steps.push(
            "All requested field values were independently read back. Verify the finished form. Do not submit or retype.",
          );
          local = undefined;
        } else local = step;
      }
      if (keyValue) {
        const pending = keyValue;
        keyValue = undefined;
        const dest =
          pending.step.key === "Find"
            ? undefined
            : f && screenPoint(f, pending.step);
        if (!f || f.stamp !== pending.stamp || !sameSurface(pending.origin, f))
          return { ok: false, error: "focus" };
        if (
          f.editing &&
          f.editorBounds &&
          (!dest || containsPoint(f.editorBounds, dest))
        ) {
          const h = await inspect(f, { kind: "type", fieldCheck: "" });
          if (
            h.valueMatches &&
            h.editable &&
            h.application === f.application &&
            !h.protected &&
            (pending.step.key === "Find"
              ? h.findField
              : !!dest && permittedField(h))
          ) {
            expectedEditor = dest ?? {
              x: f.editorBounds.x + f.editorBounds.width / 2,
              y: f.editorBounds.y + f.editorBounds.height / 2,
            };
            local = {
              ...baseStep("type", "Verified field"),
              text: pending.step.text,
            };
            shortcutInput = true;
          }
        }
        if (!shortcutInput) {
          c.steps.push(
            "The shortcut was sent but its intended empty field was not verified. No text sent. Inspect the new focus before using an individual action.",
          );
          local = undefined;
        }
      }
      if (raisedEditor) {
        const raised = raisedEditor;
        raisedEditor = undefined;
        if (
          !f ||
          f.windowRef !== raised.ref ||
          !sameDisplay(raised.bounds, f.bounds) ||
          f.stamp !== raised.stamp ||
          f.held ||
          f.search ||
          f.studio
        )
          return { ok: false, error: "focus" };
        // Only reuse an editor insertion if that exact point now belongs
        // to the active field. No stale coordinate click after a raise.
        if (
          f.editing &&
          f.editorBounds &&
          containsPoint(f.editorBounds, raised.point) &&
          f.windowBounds &&
          containsPoint(f.windowBounds, raised.point)
        )
          local = raised.step;
      }
      if (chatSent) local = undefined;
      if (
        !local &&
        f &&
        io.resolve &&
        !f.search &&
        !f.studio &&
        !f.editing &&
        f.application !== warmed
      ) {
        warmed = f.application;
        // Prepare web accessibility in parallel with the first visual decision.
        // No further input is issued by this read-only probe.
        void io
          .resolve(f, { kind: "prepareEditor", name: f.application })
          .catch(() => {});
      }
      const then = Date.now();
      const parallel = !local ? beginChoiceReview(io, c, f, signal) : undefined;
      let d: Decision;
      try {
        let early: Decision | undefined;
        if (initial && speech) {
          // Compare the complete model input AND the local control identity.
          // Never reuse coordinates after a focus, display or content change.
          if (
            !local &&
            !io.composing?.() &&
            !speech.abort.signal.aborted &&
            isDeepStrictEqual(initial.frame, f) &&
            initial.context === decisionContext(c)
          ) {
            io.trace({ action: "speechPlan", result: "confirmed" });
            early = await initial.result;
            check();
            plannerSignal = speech.abort.signal;
          } else {
            io.trace({ action: "speechPlan", result: "stale" });
            speech.abort.abort();
          }
          initial = undefined;
        }
        d =
          local ??
          early ??
          (await io.plan({ ...c, steps: c.steps.slice(-16) }, plannerSignal));
        if (d.kind !== "click" || d.intent?.relation === "stop")
          parallel?.cancel();
      } catch (e) {
        parallel?.cancel();
        const error = e instanceof VisualError ? e.code : "network";
        io.trace({
          action: "decision",
          result:
            error === "network" ||
            error === "timeout" ||
            error === "cancelled" ||
            error === "protocol"
              ? error
              : "unknown",
          ms: Date.now() - then,
        });
        throw e;
      }
      check();

      if (f?.dialogRef && !local) d = bindChoice(d, f);
      else if (f?.menu?.length && (d.kind === "click" || d.kind === "move")) {
        const rows = f.menu.filter(
          (row) => row.label === d.target && (d.kind !== "move" || row.submenu),
        );
        if (rows.length === 1) d = { ...d, x: rows[0].x, y: rows[0].y };
      }
      const decisionMs = local ? 0 : Date.now() - then;
      if (!local)
        io.trace({ action: "decision", result: "done", ms: decisionMs });
      if (await waitForDraft()) {
        stamp = undefined;
        await observe(
          "Input box closed. Check the new screen. No input was dispatched.",
        );
        continue;
      }
      check();
      if (!local && !c.deliveryCheck) {
        io.trace({ action: "proposal", result: proposalKind(d.kind) });
        if (
          c.recheck &&
          !["done", "answer", "read", "ask", "wait", "handoff"].includes(d.kind)
        ) {
          if (!task.mayReview()) return { ok: false, error: "uncertain" };
          await observe(
            "No input was sent. Check the previous result only. Use done with specific, visible evidence for the outcome resolved by the user. Do not act.",
          );
          continue;
        }
        if (
          (d.kind === "draft" || d.kind === "insertDraft") &&
          !grounded(c, d)
        ) {
          if (!rejected(d, "unknownTarget"))
            return { ok: false, error: "ambiguous" };
          c.steps.push(
            "No SelfMe action was taken. Only preview or append an explicitly requested SelfMe conversation draft, with studio intent and an exact quote. Otherwise continue the original desktop task. Never convert a failed operation into a task draft.",
          );
          continue;
        }
        if (d.intent) {
          if (d.intent.relation === "stop") {
            this.drafts.clear();
            this.search.clear();
            this.pending = undefined;
            this.verification = undefined;
            return { ok: true, outcome: { kind: "done" } };
          }
          if (
            c.recentlySubmitted &&
            d.intent.effect === "send" &&
            d.intent.relation !== "new" &&
            !memory &&
            !task.dispatched
          )
            return { ok: false, error: "uncertain" };
          if (d.intent.body === "existing" && !memory)
            return { ok: false, error: "unverifiedDraft" };
          if (d.intent.effect === "choice" && f && !sameQuestion(c, f))
            return { ok: false, error: "focus" };
          if (!grounded(c, d)) {
            if (
              d.kind === "returnWindow" ||
              d.kind === "selectTab" ||
              d.kind === "closeTabs"
            ) {
              if (!rejected(d, navigationProblem(c, d) ?? "unknownTarget"))
                throw new VisualError("noTarget");
              continue;
            }
            if (!rejected(d, "unknownTarget"))
              throw new VisualError("noTarget");
            c.steps.push(
              (d.kind === "type" || d.kind === "focusAndType") &&
                !d.message &&
                d.intent.effect === "ordinary" &&
                (d.intent.body === "observed" ||
                  c.readings?.length ||
                  c.lastAnswer)
                ? "No input was sent. Distinguish literal dictation from copying observed data. For copying use observed with exact values from readings, taskReadings or previousReadout (relation continue). Keep the requested formatting. Never invent values."
                : "No input was sent. Check the exact user wording. Quote only the action instruction, not dictated content. Never invent a send instruction or change dictated words.",
            );
            continue;
          }
          if (!c.recheck && !c.intent && d.intent.relation === "new") {
            c.pending = undefined;
            c.lastAnswer = undefined;
            c.clarificationReadings = undefined;
            if (this.active) {
              this.active.unanswered = undefined;
            }
          }
          if (c.draftFromEarlierTurn && d.intent.relation === "new") {
            this.drafts.clear();
            c.draftReady = c.draftFromEarlierTurn = false;
          }
          c.intent = d.intent;
        }
        if (d.readings?.length) {
          d = await bindReadings(io, c, d);
          check();
        }
        // A navigation proposal cannot certify a new page. It can report
        // completed earlier goals from the last view before switching away.
        task.accept(
          d.kind === "visitSite"
            ? { ...d, checks: task.departureChecks(d) }
            : d,
          f,
        );
        if (
          c.recheck &&
          d.kind === "done" &&
          c.checkpoint !== undefined &&
          c.checkpoint >= 0 &&
          c.progressState?.verified.includes(c.checkpoint + 1) &&
          task.pending &&
          f &&
          !f.held &&
          !f.search &&
          !f.studio &&
          !privateWindow(f.application)
        ) {
          // The blocked goal is now visibly satisfied. Re-plan only unverified
          // later goals on a second fresh frame. Never reuse the check as input.
          c.recheck = false;
          c.checkpoint = undefined;
          c.intent = undefined;
          this.inFlight = undefined;
          c.steps.push(
            "The previously blocked outcome is now verified. Resume only remaining ordered outcomes on this new view. Never repeat verified work.",
          );
          continue;
        }
        if (task.justRetained) {
          io.trace({ action: "goalSequence", result: "retained" });
          c.steps.push(
            "The new request did not cancel the interrupted one. Check orderedOutcomes and finish each remaining goal. Use relation continue for an earlier outcome. Re-observe before acting. Never repeat dispatched input.",
          );
        } else if (!task.retained && d.intent?.relation === "new") {
          c.interrupted = undefined;
          if (this.active) this.active.carried = undefined;
        }
        if (
          !c.recheck &&
          f &&
          (d.kind === "openApp" ||
            d.kind === "activateApp" ||
            d.kind === "quitApp")
        ) {
          const op = d.kind === "quitApp" ? "quit" : "open";
          direct =
            c.intent?.effect === op &&
            (!c.intent.application ||
              launcherMatches(
                { name: d.target, x: 0, y: 0 },
                c.intent.application,
              )) &&
            (op === "open" || io.platform === "darwin")
              ? bindLauncher(d, f)
              : undefined;
          if (!direct) {
            if (
              matchingIcons(
                f,
                d.target,
                d.kind === "openApp" ? "any" : "running",
              ).length > 1
            ) {
              if (!rejected(d, "launcherAmbiguous"))
                return { ok: false, error: "launcherAmbiguous" };
              continue;
            }
            if (!rejected(d, "unknownTarget"))
              throw new VisualError("noTarget");
            c.steps.push(
              "No unique launcher or foreground app was bound. Inspect visible controls or search instead.",
            );
            continue;
          }
          local = d = direct.step;
        } else if (
          d.kind === "enterApp" &&
          f &&
          entryAllowed(c.intent, f, d.target) &&
          io.resolve &&
          !entryTried
        ) {
          const entry = await io.resolve(f, {
            kind: "entry",
            name: f.application,
          });
          check();
          if (
            entry &&
            entry.label === d.target &&
            plainEntryLabel(entry.label, f)
          ) {
            direct = {
              purpose: "entry",
              name: f.application,
              step: baseStep("enterApp", entry.label, inImage(f, entry)),
            };
            local = d = direct.step;
          }
        } else if (!c.deliveryCheck && !c.draftReady && !menuOwner)
          direct = undefined;
      }
      if (c.deliveryCheck) {
        // Do not interpret free-form status prose as a new request or as
        // evidence of delivery. Only verification is allowed after submission.
        if (
          !["answer", "read", "done", "wait", "ask", "handoff"].includes(d.kind)
        )
          return { ok: false, error: "uncertain" };
        if (
          d.delivery === "visible" &&
          f &&
          sentOrigin &&
          !(io.effect?.(sentOrigin, f) ?? sentOrigin.jpeg !== f.jpeg)
        )
          d = { ...d, delivery: "unknown" };
        if (d.delivery === "visible") task.confirmDelivery(deliveryGoal);
        const reply = deliveryReply(c, d);
        if (reply) {
          io.trace({
            action: "delivery",
            result:
              d.delivery === "visible"
                ? "confirmed"
                : d.delivery === "failed"
                  ? "rejected"
                  : "unknown",
          });
          if (d.delivery === "visible")
            io.trace({ action: "verify", result: "done" });
          return reply;
        }
        c.deliveryCheck = { ...c.deliveryCheck, retry: true };
        io.trace({ action: "delivery", result: "alternative" });
        c.steps.push(
          "Read the new screen once. Report delivery status in delivery. No further input or success commentary.",
        );
        await sleep(520, signal);
        check();
        this.inFlight = undefined;
        continue;
      }
      if (
        awaitingKeyEffect === "KeySequence" &&
        previous &&
        f &&
        !["done", "wait", "ask", "handoff", "read", "answer"].includes(
          d.kind,
        ) &&
        !(io.effect?.(previous, f) ?? previous.jpeg !== f.jpeg)
      )
        return { ok: false, error: "uncertain" };
      if (
        outstanding &&
        !["click", "done", "wait", "ask", "handoff"].includes(d.kind)
      )
        return { ok: false, error: "uncertain" };
      if (
        f &&
        (d.kind === "closeTabs" ||
          d.kind === "selectTab" ||
          d.kind === "returnWindow")
      ) {
        const route = surfaceRoute(c, d);
        if (
          !route ||
          !io.surfaceInput ||
          this.typed?.message ||
          form ||
          chatSent ||
          pendingComposition ||
          awaitingSubmission ||
          needsInsertion
        ) {
          if (!rejected(d, "surface")) return { ok: false, error: "noTarget" };
          continue;
        }
        const out = await followSurface({
          c,
          route,
          io,
          task,
          memory: this.surfaces,
          turn,
          capture: () => {
            this.inFlight = undefined;
            return this.frame(true);
          },
          wait: (ms) => sleep(ms, signal),
          check,
        });
        check();
        if (out.state === "uncertain") return { ok: false, error: "uncertain" };
        if (out.stamp) {
          this.drafts.clear();
          awaitingSite = false;
          if (this.active?.id === turn) this.active.unanswered = undefined;
          if (firstAction) {
            io.trace({
              action: "firstAction",
              result: "done",
              ms: Date.now() - start,
            });
            firstAction = false;
          }
          previous = f;
          stamp = out.stamp;
          previousKind = undefined;
          transition = out.after;
          verifiedGesture = out.state === "done";
          awaitingKeyEffect = null;
          lastEditor = undefined;
          this.lastInsertion = undefined;
          menuOwner = undefined;
          direct = undefined;
          lastMiss = undefined;
          lastAction = "";
          waits = 0;
          verify = false;
          c.recovery = undefined;
          rejectedSinceInput = false;
          c.attempts = undefined;
          routes.advanced();
        }
        if (
          out.state === "done" &&
          "tabs" in route &&
          canVerify(d, "tabs", true)
        )
          return verified(true);
        if (out.state === "miss") {
          if (!rejected(d, "changed")) return { ok: false, error: "noTarget" };
          c.steps.push(
            "The exact control is no longer available. Use current slots or a visible alternative. Never repeat verified work.",
          );
        } else if (out.state === "dialog") {
          c.steps.push(
            "Tab action opened a dialog. Stop the batch. Resolve only the user's specified choice, then recheck tabs and remaining count.",
          );
        }
        continue;
      }
      if (d.kind === "visitSite") {
        const request = websiteRequest(c, d);
        if (
          !request ||
          !io.web ||
          !f ||
          f.studio ||
          f.search ||
          f.held ||
          this.typed?.message ||
          form ||
          chatSent ||
          pendingComposition ||
          awaitingSubmission ||
          needsInsertion
        ) {
          if (!rejected(d, "webAddress"))
            return { ok: false, error: "webAddress" };
          continue;
        }
        if (opened.has(request.href)) {
          if (!rejected(d, "webUnconfirmed"))
            return { ok: false, error: "webUnconfirmed" };
          continue;
        }
        const browser = io.web(request);
        if (!browser) return { ok: false, error: "browserUnavailable" };
        this.inFlight = undefined;
        let fresh = await this.frame(true);
        check();
        if (fresh.stamp !== f.stamp || fresh.held || io.composing?.())
          return { ok: false, error: "takeover" };
        // Website navigation is independent of the old window. A previous
        // close/launch may still be animating. Settle once, never reuse a
        // coordinate or reopen a website after the request was issued.
        if (
          fresh.focus !== f.focus ||
          fresh.windowRef !== f.windowRef ||
          !sameDisplay(f.bounds, fresh.bounds)
        ) {
          io.trace({ action: "focusRecovery", result: "started" });
          const settling = fresh;
          await sleep(140, signal);
          check();
          this.inFlight = undefined;
          fresh = await this.frame(true);
          check();
          if (fresh.stamp !== f.stamp || fresh.held || io.composing?.())
            return { ok: false, error: "takeover" };
          if (
            fresh.focus !== settling.focus ||
            fresh.windowRef !== settling.windowRef ||
            !sameDisplay(settling.bounds, fresh.bounds)
          ) {
            await observe(
              "The prior window is still changing. No navigation was issued. Check the remaining outcomes on the settled desktop.",
            );
            continue;
          }
        }
        if (
          fresh.studio ||
          fresh.search ||
          fresh.dialogRef ||
          fresh.menu?.length
        ) {
          if (!rejected(d, "changed")) return { ok: false, error: "focus" };
          c.steps.push(
            "No navigation was issued. Resolve the visible interruption first, then continue the remaining outcomes.",
          );
          continue;
        }
        // This is a foreground navigation, not editor input. A successful
        // dispatch does not prove that the requested website has loaded.
        const ticket = task.issue("visitSite");
        opened.add(request.href);
        if (this.active?.id === turn) this.active.unanswered = undefined;
        io.activity(turn, true, undefined, true);
        io.trace({ action: "visitSite", result: "started" });
        check();
        c.steps.push(
          "Requested the website in a foreground browser. Never reopen this destination. Check the actual page before continuing. A tab, an error or a loading indicator is insufficient.",
        );
        try {
          await browser.open();
        } catch {
          task.settle(ticket, "uncertain");
          check();
          io.trace({ action: "visitSite", result: "uncertain" });
          return { ok: false, error: "webLaunch" };
        }
        check();
        task.settle(ticket, "delivered");
        task.dispatchedFrom(fresh);
        io.activity(turn, false, true);
        if (firstAction) {
          io.trace({
            action: "firstAction",
            result: "done",
            ms: Date.now() - start,
          });
          firstAction = false;
        }
        stamp = fresh.stamp;
        previous = fresh;
        previousKind = undefined;
        awaitingKeyEffect = null;
        waits = 0;
        verify = false;
        this.search.clear();
        this.lastInsertion = undefined;
        needsInsertion = false;
        rejectedSinceInput = false;
        c.attempts = undefined;
        routes.advanced();
        awaitingSite = true;
        transition = await observeBrowser(
          fresh,
          browser,
          () => {
            this.inFlight = undefined;
            return this.frame(true);
          },
          check,
          signal,
        );
        if (!transition) {
          io.trace({ action: "visitSite", result: "uncertain" });
          return { ok: false, error: "webLaunch" };
        }
        io.trace({ action: "visitSite", result: "observed" });
        continue;
      }
      if (
        d.kind === "showStudio" ||
        d.kind === "hideStudio" ||
        d.kind === "quitStudio" ||
        d.kind === "endAwaken"
      ) {
        if (c.intent?.effect !== "studio" || !io.session || c.recheck)
          throw new VisualError("noTarget");
        this.allowStudio = d.kind === "showStudio";
        expectStudio = this.allowStudio && canVerify(d, "studio");
        if (
          d.kind === "showStudio" &&
          (f?.studio || c.steps.includes("SelfMe requested"))
        ) {
          if (f?.studio) return { ok: true, outcome: { kind: "done" } };
          return { ok: false, error: "window" };
        }
        if (!io.session(d.kind)) return blockedStep("manualQuit");
        io.trace({ action: "studio", result: "done" });
        if (d.kind !== "showStudio")
          return { ok: true, outcome: { kind: "done" } };
        previous = undefined;
        stamp = undefined;
        this.inFlight = undefined;
        c.steps.push(
          "SelfMe requested",
          "SelfMe was requested. Verify the workspace on the next frame and continue the original request.",
        );
        await sleep(170, signal);
        continue;
      }
      // A short acknowledgement (or a second clarification) must not
      // turn a still unanswered question into a failed, forgotten task.
      // Never carry a dialog choice, delivery or uncertain input this way.
      const openQuestion =
        c.pending &&
        !c.pending.surface &&
        c.pending.subject !== "choice" &&
        !previous &&
        !task.dispatched &&
        !task.uncertain &&
        !c.recheck &&
        !c.draftReady &&
        !c.deliveryCheck &&
        !this.typed?.message &&
        !f?.dialogRef &&
        d.intent?.relation === "continue" &&
        d.intent.effect === "ordinary"
          ? c.pending
          : undefined;
      if (
        openQuestion &&
        d.text.trim() &&
        ((d.kind === "ask" && d.target === "pending") ||
          (d.kind === "answer" && task.pending && !d.checks?.length))
      ) {
        c.holdingQuestion = true;
        c.askedAbout = openQuestion.subject;
        return { ok: true, outcome: { kind: "ask", text: d.text.trim() } };
      }
      if (
        d.kind === "ask" &&
        c.pending &&
        !previous &&
        (questionSubject(d) === c.pending.subject ||
          d.text === c.pending.question)
      ) {
        if (clarified) {
          if (!openQuestion || !d.text.trim())
            return { ok: false, error: "ambiguous" };
          c.askedAbout = questionSubject(d);
          return { ok: true, outcome: { kind: "ask", text: d.text.trim() } };
        }
        clarified = true;
        c.steps.push(
          "Resolve the user's latest reply against the original request and the current view. Keep the original destination. Inspect the referenced source or choose a suitable example if delegated. If the user needs time, use ask with target pending. Otherwise ask only for the specific remaining distinction, without repeating the original question.",
        );
        continue;
      }
      if (
        task.needsProof &&
        task.pending &&
        !c.deliveryCheck &&
        (d.kind === "done" ||
          (d.kind === "ask" && !d.target.trim()) ||
          d.kind === "answer" ||
          d.kind === "read" ||
          d.kind === "draft" ||
          d.kind === "insertDraft")
      ) {
        if (!task.mayReview()) {
          io.trace({ action: "goalSequence", result: "uncertain" });
          return {
            ok: false,
            error: awaitingSite ? "webUnconfirmed" : "uncertain",
          };
        }
        io.trace({ action: "goalSequence", result: "alternative" });
        await observe(
          "Complete the checks array even when the final action is read or answer. Pair each pending goal number with specific evidence from this screen. If evidence is missing continue the unfinished part. Never repeat an input whose result is unclear.",
        );
        continue;
      }
      if (
        d.kind === "ask" ||
        d.kind === "answer" ||
        d.kind === "read" ||
        d.kind === "draft" ||
        d.kind === "insertDraft"
      ) {
        const text = d.text.trim() || (d.kind === "insertDraft" && c.preview);
        if (!text) throw new VisualError("protocol");
        if (d.kind === "ask") c.askedAbout = questionSubject(d);
        return { ok: true, outcome: { kind: d.kind, text } };
      }
      if (d.kind === "clearGuide") {
        this.clearGuide();
        return { ok: true, outcome: { kind: "done" } };
      }
      if (d.kind === "handoff") {
        const reason: GuardReason =
          d.target === "access"
            ? "manualAccess"
            : d.target === "submit"
              ? "manualSend"
              : d.target === "quit"
                ? "manualQuit"
                : d.target === "unsaved"
                  ? "manualClose"
                  : "handoff";
        io.trace({ action: "plannerHandoff", result: reason });
        // Separate native verification from a planner labelling an app
        // question as a permission. A handoff by itself is never a click.
        if (
          !c.recheck &&
          f &&
          !f.search &&
          !f.studio &&
          !privateWindow(f.application) &&
          ((reason === "manualClose" && !!f.dialogRef) ||
            (f.dialogRef &&
              (reason === "manualAccess" || d.target === "protected")))
        ) {
          if (!choiceReplanned) {
            choiceReplanned = true;
            await observe(
              "Inspect the current dialog. Use choice for a choice already expressed by the user. If it is missing, ask only about the actual decision. A visible button does not require manual takeover. Use handoff access only for private authentication.",
            );
            continue;
          }
          if (reason === "manualClose") {
            if (c.pending?.subject === "choice")
              return { ok: false, error: "ambiguous" };
            c.askedAbout = "choice";
            return {
              ok: true,
              outcome: {
                kind: "ask",
                text:
                  c.locale === "zh-CN"
                    ? "要保存这些修改，还是不保存？"
                    : "Save these changes or discard them?",
              },
            };
          }
          if (d.target === "protected") return { ok: false, error: "noTarget" };
        }
        if (
          reason === "manualAccess" &&
          c.intent?.effect === "enter" &&
          !reviewedIntent
        ) {
          reviewedIntent = true;
          await observe(
            "Distinguish an ordinary existing-profile Enter button from an actual authentication step. The user explicitly asked to press it. If it is a normal entry use enterApp, otherwise protect credentials, consent and verification.",
          );
          continue;
        }
        if (
          !reviewedIntent &&
          !c.recheck &&
          (reason === "manualQuit" ||
            (reason === "manualSend" && requestedDelivery(c)))
        ) {
          reviewedIntent = true;
          await observe(
            "Check the actual obstacle. A normal Quit for the requested app does not require a handoff. Never assume unsaved changes. For a message you can composeChat, and sendChat only to the verified destination when explicitly asked. Respect all other handoffs.",
          );
          continue;
        }
        if (
          reason === "manualClose" &&
          f &&
          !f.dialogRef &&
          !c.recheck &&
          !privateWindow(f.application)
        ) {
          if (reviewedIntent) return { ok: false, error: "noTarget" };
          reviewedIntent = true;
          await observe(
            "No native dialog was detected. Do not assume unsaved changes or ask the person to perform ordinary navigation. Inspect tabs, window controls or menus and resolve any actual prompt according to the user's decision.",
          );
          continue;
        }
        if (reason === "manualQuit")
          return { ok: false, error: "closePending" };
        // An unresolved private chat is a verification failure, not a
        // request for the person to operate a protected control.
        if (
          reason === "manualSend" &&
          requestedDelivery(c) &&
          (awaitingSubmission || c.draftReady)
        )
          return { ok: false, error: "unverifiedDraft" };
        if (d.target === "unavailable" && awaitingSite) {
          if (!task.mayReview()) return { ok: false, error: "webUnconfirmed" };
          await observe(
            "The site was requested once. Check this fresh frame for the actual page. Wait for loading if necessary. An empty tab or error page cannot prove arrival. If the page is unavailable use handoff unavailable. Do not relaunch or ask the user to confirm.",
          );
          continue;
        }
        if (reason === "handoff" && observeAgain === 0) {
          io.trace({ action: "reviewHandoff", result: "alternative" });
          await observe(
            "Check what the visible control actually affects. Removing a shortcut or changing a view leaves the underlying data intact. Use the real menu or a supported launcher action and verify the result. For a technical obstacle inspect another route or state the specific problem. Hand off only a genuinely protected step.",
          );
          continue;
        }
        if (reason === "handoff" && d.target !== "protected")
          return { ok: false, error: "noTarget" };
        return blockedStep(reason);
      }
      if (!f) return { ok: false, error: "video" };
      if (d.kind === "fillFields") {
        if (
          formTried ||
          outstanding ||
          chatSent ||
          form ||
          c.recheck ||
          this.typed ||
          needsInsertion
        )
          return { ok: false, error: "noTarget" };
        formTried = true;
        try {
          form = await bindFields(
            c,
            f,
            d,
            (p) => screenPoint(f, p),
            (a) => inspect(f, a),
          );
        } catch (error) {
          if (!(
            error instanceof VisualError &&
            ["noTarget", "obscured"].includes(error.code)
          ))
            throw error;
        }
        check();
        if (!form) {
          io.trace({ action: "fieldSequence", result: "rejected" });
          c.steps.push(
            "No fields were changed. Use individual actions on confirmed fields. Do not attempt fillFields again.",
          );
          continue;
        }
        finishForm = canVerify(d, "ordinary");
        io.trace({ action: "fieldSequence", result: "started" });
        const step = await fieldStep(form, f, (a) => inspect(f, a));
        if (!step || step === "finished") return { ok: false, error: "focus" };
        d = step;
      }
      if (d.kind === "key" && !form) {
        if (
          d.key === "ClearEditor" &&
          clearedEditors.has(this.editorIdentity(f) ?? "")
        )
          return { ok: false, error: "uncertain" };
        if (
          (avoidKey && d.key === "KeySequence") ||
          !shortcutAllowed(c, f, d) ||
          (d.text &&
            (d.key === "Tab" || d.key === "ShiftTab") &&
            !screenPoint(f, d)) ||
          awaitingKeyEffect === d.key
        ) {
          if (++shortcutMisses > 1) return { ok: false, error: "noTarget" };
          io.trace({ action: "keyboardPath", result: "rejected" });
          c.steps.push(
            "Shortcut unavailable or already attempted. No additional input sent. Use the requested visible controls and verify progress.",
          );
          continue;
        }
      }
      if (d.kind === "pressSeries") {
        if (seriesTried) return { ok: false, error: "noTarget" };
        seriesTried = true;
        if (
          !c.recheck &&
          !c.recovery &&
          !chatSent &&
          !this.typed &&
          !menuOwner &&
          !previous &&
          !needsInsertion &&
          d.buttons
        ) {
          series = await bindSeries(
            f,
            d.buttons,
            (b) => screenPoint(f, b),
            async (input, step) => {
              check();
              try {
                const hit = await io.hit(f, input);
                check();
                return risky(hit, input, step, c.intent, undefined, f)
                  ? undefined
                  : hit;
              } catch (error) {
                if (
                  error instanceof VisualError &&
                  ["noTarget", "obscured", "focus", "access"].includes(
                    error.code,
                  )
                )
                  return;
                throw error;
              }
            },
          );
          check();
        }
        if (!series) {
          io.trace({ action: "actionGroup", result: "rejected" });
          c.steps.push(
            "No group was dispatched. Use only one verified individual step at a time on the latest screen. Do not use pressSeries again.",
          );
          continue;
        }
        outstanding = series;
        io.trace({ action: "actionGroup", result: "started" });
        d = series.remaining[0].step;
      }
      if (d.kind === "box" || d.kind === "circle" || d.kind === "arrow") {
        const a = screenPoint(f, d),
          b = screenPoint(f, { x: d.x2, y: d.y2 });
        if (!io.guide || !a || !b || !d.text.trim())
          throw new VisualError("protocol");
        const latest = await this.frame(true);
        check();
        if (
          f.stamp !== latest.stamp ||
          f.focus !== latest.focus ||
          !sameDisplay(f.bounds, latest.bounds)
        )
          throw new VisualError("focus");
        if (!(await io.guide({ kind: d.kind, start: a, end: b }, valid)))
          throw new VisualError("pointer");
        check();
        this.guideFocus = latest.focus;
        c.steps.push(
          JSON.stringify({
            guide: d.kind,
            target: d.target,
            x: d.x,
            y: d.y,
            x2: d.x2,
            y2: d.y2,
          }),
        );
        io.trace({ action: "guide", result: "done" });
        return { ok: true, outcome: { kind: "answer", text: d.text.trim() } };
      }
      if (d.kind === "done") {
        if (rejectedSinceInput && (!task.needsProof || task.pending))
          return { ok: false, error: "noTarget" };
        if (closeFallback && previous) {
          const verifiedClose = await confirmMenuClose(closeFallback.ref);
          if (!verifiedClose.ok || !task.compound) return verifiedClose;
          closeFallback = undefined;
          verifiedGesture = true;
        }
        if (
          outstanding ||
          ((formTried || seriesTried || shortcutMisses > 0) && !previous)
        )
          return { ok: false, error: "uncertain" };
        // Focusing a requested field cannot by itself satisfy a typing step.
        if (needsInsertion) return { ok: false, error: "focus" };
        if (f.search && this.search.owns(f)) {
          if (verify) return { ok: false, error: "noTarget" };
          verify = true;
          c.steps.push(
            "Only system search is visible. No app window has opened. Do not report success. Check the requested application name or ask if ambiguous.",
          );
          continue;
        }
        if ((requestedDelivery(c) || awaitingSubmission) && !chatSent) {
          if (needsSubmissionCheck)
            return { ok: false, error: "unverifiedDraft" };
          needsSubmissionCheck = true;
          c.steps.push(
            "The requested submission has NOT been dispatched. Check the visible conversation and draft. If both are verified, use sendChat. Never claim this was sent just because it was typed.",
          );
          continue;
        }
        if (c.recovery) return { ok: false, error: "noTarget" };
        if (
          quitting &&
          (f.application === quitting ||
            f.launchers?.some((icon) => icon.name === quitting && icon.running))
        ) {
          if (verify) return { ok: false, error: "closePending" };
          c.steps.push(
            "The application still appears to be running. Check for unsaved work. Do not repeat Quit or force quit. Resolve a visible prompt according to the user’s actual choice, then verify.",
          );
          verify = true;
          await sleep(420, signal);
          continue;
        }
        if (
          previous &&
          previousKind !== "move" &&
          !verifiedGesture &&
          previous.focus === f.focus &&
          (!(io.effect?.(previous, f) ?? previous.jpeg !== f.jpeg) ||
            (previousKind === "search" && !f.search))
        ) {
          if (verify) return { ok: false, error: "uncertain" };
          verify = true;
          c.steps.push(
            "The display is unchanged. Verify the intended effect on a later frame. Do not repeat an action.",
          );
          await sleep(380, signal);
          continue;
        }
        if (previous) io.trace({ action: "verify", result: "done" });
        return { ok: true, outcome: { kind: "done" } };
      }
      if (d.kind === "wait") {
        if (++waits > 3)
          return {
            ok: false,
            error: awaitingSite ? "webUnconfirmed" : "stillWaiting",
          };
        // Wake up as soon as the observed transition is meaningful. Don't
        // send the identical screen repeatedly while a window is opening.
        const until = performance.now() + Math.min(2500, 900 * waits);
        do {
          await sleep(145, signal);
          check();
          this.inFlight = undefined;
          const next = await this.frame(true);
          check();
          if (next.stamp !== f.stamp || next.held) {
            const change = inputChange(f, next);
            if (
              change === "input" ||
              (change === "changed" && (io.changed?.(f, next) ?? true))
            )
              throw new VisualError("takeover");
            transition = next;
            break;
          }
          transition = next;
          if (
            next.focus !== f.focus ||
            next.application !== f.application ||
            next.search !== f.search ||
            next.editing !== f.editing ||
            (io.effect?.(f, next) ?? next.jpeg !== f.jpeg)
          )
            break;
        } while (performance.now() < until);
        c.steps.push("Waited for a visible change. Recheck.");
        continue;
      }
      if (c.recheck) return { ok: false, error: "uncertain" };
      waits = 0;
      let raiseFor: Decision | undefined;
      let compose: Decision | undefined;
      // Search owns replacement of its visible, still-focused query.
      if (f.search && ["focusAndType", "type"].includes(d.kind))
        d = { ...d, kind: "search" };
      if (d.kind === "focusAndType" || d.kind === "composeChat") {
        if (
          f.studio &&
          (d.kind === "composeChat" || d.message || d.intent?.effect === "send")
        ) {
          if (!rejected(d, "field")) return { ok: false, error: "noTarget" };
          c.steps.push(
            "Never send or submit in SelfMe. Use draft for a requested preview, insertDraft for a requested append to the current conversation. Only edit visually at a requested caret or in a different, explicitly selected SelfMe conversation.",
          );
          continue;
        }
        if (c.recheck || chatSent || this.typed || !visualInput(f, d))
          return { ok: false, error: "noTarget" };
        const p = screenPoint(f, d);
        const route = p ? insertionRoute(f, p, lastEditor) : "unavailable";
        if (
          p &&
          route === "unavailable" &&
          f.windowBounds &&
          !containsPoint(f.windowBounds, p) &&
          !f.held &&
          !f.studio &&
          !f.search &&
          !f.menu?.length &&
          d.kind === "focusAndType" &&
          d.intent?.effect === "ordinary" &&
          !d.message &&
          !form &&
          !outstanding &&
          !c.draftReady
        ) {
          // Ask the OS for the visible window here. This is activation only:
          // a background control cannot consume the user's text or a click.
          raiseFor = d;
          d = baseStep("click", "Visible window", { x: d.x!, y: d.y! });
        } else if (!p || route === "unavailable") {
          if (!rejected(d, "field")) return { ok: false, error: "noTarget" };
          continue;
        } else if (route === "focus") {
          compose = d;
          d = baseStep("click", d.target || "Editor", { x: d.x!, y: d.y! });
        } else {
          if (route === "anchored") editingAnchor = lastEditor!.point;
          else expectedEditor = p;
          d = { ...d, kind: "type" };
        }
      }
      if (
        d.kind === "enterApp" &&
        (entryTried || !entryAllowed(c.intent, f, d.target))
      )
        return { ok: false, error: "noTarget" };
      const windowStep =
        isWindowKind(d.kind) && !c.recheck && !f.studio
          ? bindWindow(f, d, (p) => screenPoint(f, p))
          : undefined;
      if (
        windowStep &&
        (windowMiss ||
          completedWindows.has(
            windowStep.windowOp + ":" + windowStep.windowRef,
          ))
      )
        return { ok: false, error: "uncertain" };
      if (windowStep?.alreadyPlaced) {
        // A no-op has no dispatch fence. Verify it against a second, live
        // observation so a stale prepared frame cannot imply success.
        const latest = await this.frame(true);
        check();
        if (
          latest.stamp !== f.stamp ||
          latest.focus !== f.focus ||
          latest.windowRef !== windowStep.windowRef ||
          !bindWindow(latest, d, () => undefined)?.alreadyPlaced
        )
          return { ok: false, error: "uncertain" };
        io.trace({ action: "verify", result: "done" });
        if (!task.compound) return { ok: true, outcome: { kind: "done" } };
        completedWindows.add(windowStep.windowOp + ":" + windowStep.windowRef);
        c.steps.push(
          "The current window already has the requested placement. Record that and continue the remaining outcomes.",
        );
        transition = latest;
        continue;
      }
      const boundPoint =
        editingAnchor ??
        (lastEditor &&
        previousKind === "click" &&
        !f.editing &&
        sameEditorSurface(lastEditor, f)
          ? lastEditor.point
          : undefined);
      const action: VisualInput | undefined =
        f.search && d.kind === "search"
          ? this.search.bind(f, d)
          : windowStep
            ? { kind: "window", ...windowStep }
            : visualInput(f, d, boundPoint);
      if (!action) {
        if (
          !rejected(
            d,
            f.search
              ? "searchResult"
              : d.kind === "type" && d.text.includes("\n") && !f.multiline
                ? "multiline"
                : "unknownTarget",
          )
        )
          throw new VisualError("noTarget");
        continue;
      }
      if (
        local &&
        ((direct?.purpose === "dock" && action.kind === "rightClick") ||
          (direct?.purpose === "activate" && action.kind === "click"))
      )
        action.requireRunning = true;
      if (raiseFor) action.focusOnly = true;
      if (form && (action.kind === "type" || action.kind === "click")) {
        const field = form.fields[form.index];
        action.fieldCheck = "";
        if (action.kind === "type") expectedEditor = field.point;
      }
      if (shortcutInput && action.kind === "type") action.fieldCheck = "";
      if (action.kind === "type" && !f.search && !f.studio) {
        if (boundPoint) action.editorPoint = boundPoint;
      }
      if (d.kind === "sendChat") {
        if (!sameDestination(this.typed?.message, d.message)) {
          io.trace({ action: "recipient", result: "rejected" });
          return { ok: false, error: "unverifiedDraft" };
        }
        deliveryGoal = d.message?.goal ?? this.typed?.message?.goal;
        if (chatSent) return { ok: false, error: "uncertain" };
        if (
          (!awaitingSubmission && !c.draftFromEarlierTurn) ||
          !requestedDelivery(c)
        )
          return { ok: false, error: "unverifiedDraft" };
        if (
          !c.draftReady ||
          !this.typed ||
          f.studio ||
          f.search ||
          (!f.editing && !this.typed.visual)
        )
          return { ok: false, error: "unverifiedDraft" };
        if (this.typed.visual) {
          const proof = this.typed.visual;
          if (d.text.normalize("NFC") !== this.typed.text.normalize("NFC"))
            return { ok: false, error: "unverifiedDraft" };
          action.editorPoint = proof.point;
          action.verifiedPixels = true;
        }
        action.expectedDraft = this.typed.text;
        if (
          action.key === "SubmitDraft" &&
          (onlyClicks || c.intent?.pointerOnly || !!this.typed.visual)
        ) {
          if (onlyClicks) return { ok: false, error: "unverifiedDraft" };
          onlyClicks = true;
          c.steps.push(
            "Use the exact visible Send button, no Return was sent.",
          );
          continue;
        }
      }
      if (chatSent && !["move", "scroll"].includes(action.kind))
        return { ok: false, error: "uncertain" };
      if (searchUnavailable && action.kind === "search")
        return { ok: false, error: "unavailable" };
      const signature = JSON.stringify(action);
      if (
        lastAction === signature &&
        previous &&
        !(io.effect?.(previous, f) ?? previous.jpeg !== f.jpeg)
      ) {
        if (
          ++repetitions > 1 ||
          !["scroll", "move", "key"].includes(action.kind)
        )
          return { ok: false, error: "noTarget" };
      } else repetitions = 0;
      lastAction = signature;
      let act: VisualInput["kind"] = action.kind;
      const t = Date.now();
      let submissionProof: import("./awaken-draft.ts").Draft | undefined;
      let dispatched = false,
        located = false;
      try {
        if (action.point && d.kind !== "sendChat") io.prepare?.(action.point);
        let hit = await io.hit(f, action);
        check();
        if (
          !action.focusOnly &&
          !local &&
          !direct &&
          !form &&
          !outstanding &&
          !compose &&
          d.kind === "click" &&
          action.kind === "click" &&
          action.point &&
          f.windowBounds &&
          !containsPoint(f.windowBounds, action.point) &&
          c.intent?.effect === "ordinary" &&
          !f.menu?.length &&
          !f.studio &&
          !f.search &&
          !hit.launcher &&
          !hit.studio &&
          !hit.search &&
          !hit.protected &&
          hit.application !== f.application &&
          !hit.label &&
          !hit.editable
        ) {
          action.focusOnly = true;
          hit = await inspect(f, action);
        }
        if (
          action.focusOnly &&
          (hit.role !== "WindowSurface" ||
            !hit.focusRef ||
            !hit.fence ||
            hit.focusRef === f.windowRef ||
            hit.launcher ||
            hit.search ||
            hit.editable ||
            hit.studio ||
            hit.protected ||
            privateWindow(hit.application))
        )
          throw new VisualError("noTarget", true);
        located = true;
        check();
        if (action.kind === "drag" && action.end) {
          const dest = await inspect(f, { kind: "move", point: action.end });
          if (
            dest.protected ||
            dest.studio ||
            dest.launcher ||
            dest.search ||
            dest.application !== f.application ||
            /发送|提交|移除|删除|废纸篓|回收站|上传|支付|密码|\b(?:upload|submit|send|trash|delete|remove|password)\b/iu.test(
              dest.label,
            )
          )
            throw new VisualError("noTarget", true);
          if (!localDragRole.test(hit.role)) {
            if (
              (!sameCanvas(f, hit, dest, action) &&
                (!movableItem.test(hit.role) ||
                  (!movableItem.test(dest.role) &&
                    !dropList.test(dest.role)))) ||
              operatorOnly(
                { kind: "click", ref: "destination" },
                { name: dest.label || dest.role, role: dest.role },
              )
            )
              throw new VisualError("noTarget", true);
            action.dropFence = dest.fence;
          }
        }
        if (
          action.fieldCheck !== undefined &&
          (!hit.valueMatches ||
            (form && hit.fence !== form.fields[form.index].fence))
        )
          return { ok: false, error: "focus" };
        if (
          d.kind === "sendChat" &&
          action.key === "SubmitDraft" &&
          !hit.canReturn
        ) {
          if (onlyClicks) return { ok: false, error: "unverifiedDraft" };
          onlyClicks = true;
          c.steps.push(
            "Focused field does not advertise Enter to send. No submission attempted. Use sendChat with the visible send button.",
          );
          continue;
        }
        if (outstanding) {
          const expected = outstanding.remaining[0];
          if (
            !expected ||
            action.kind !== "click" ||
            hit.role !== expected.role ||
            hit.label !== expected.label ||
            hit.application !== outstanding.origin.application ||
            f.focus !== outstanding.origin.focus ||
            hit.editable ||
            hit.studio ||
            hit.launcher ||
            hit.search ||
            hit.visual ||
            hit.protected ||
            (series && hit.fence !== expected.fence)
          )
            throw new VisualError("obscured");
          if (
            previous &&
            !(io.effect?.(previous, f) ?? previous.jpeg !== f.jpeg)
          )
            return { ok: false, error: "uncertain" };
        }
        // A moving Dock icon can reveal another target underneath. A direct
        // launch may never become an ordinary click in the foreground app.
        if (
          local &&
          action.kind === "doubleClick" &&
          f.search &&
          finishedSearch
        ) {
          if (
            !hit.launcher ||
            !hit.search ||
            !searched ||
            !hit.label ||
            !launcherMatches({ name: hit.label, x: 0, y: 0 }, searched)
          )
            throw new VisualError("noTarget");
        }
        if (
          local &&
          (direct?.purpose === "open" ||
            direct?.purpose === "activate" ||
            (direct?.purpose === "dock" && action.kind === "rightClick")) &&
          !f.search
        ) {
          const expected = visibleApp(
            f,
            direct.name,
            direct.purpose === "dock" || direct.purpose === "activate"
              ? "running"
              : "any",
          );
          if (
            !expected ||
            (direct.purpose === "dock" && !expected.running) ||
            !hit.launcher ||
            !hit.label ||
            !launcherMatches(expected, hit.label)
          )
            throw new VisualError("noTarget");
        }
        if (hit.launcher && hit.label && action.point) {
          // Search rows and launcher icons can have the same title. Their
          // native identities belong to different surfaces. Never require
          // an application result to carry a Dock/taskbar item reference.
          const matching = hit.search
            ? undefined
            : f.launchers?.filter(
                (i) =>
                  i.name === hit.label &&
                  (!action.requireRunning || i.running !== false),
              );
          // Knowing the point under the pointer doesn't tell us which
          // installation the user intended. Keep title-only launches ambiguous.
          if (matching && matching.length > 1) {
            io.trace({ action: "locate", result: "ambiguous" });
            if (!rejected(d, "launcherAmbiguous"))
              return { ok: false, error: "launcherAmbiguous" };
            continue;
          }
          const icon = matching?.[0];
          if (icon?.dockRef && hit.ownerRef !== icon.dockRef)
            throw new VisualError("obscured");
          const name = hit.label.trim().toLowerCase();
          const expected = (d.kind === "search" ? d.text : d.target)
            .trim()
            .toLowerCase();
          if (
            f.search &&
            f.selectedApp &&
            expected === f.selectedApp.name.trim().toLowerCase() &&
            (!hit.search || expected !== name)
          )
            throw new VisualError("noTarget");
          if (
            (icon || hit.search) &&
            !(icon && launcherMatches(icon, expected)) &&
            !expected.includes(name) &&
            !name.includes(expected)
          )
            throw new VisualError("noTarget");
        }
        if (
          f.search &&
          action.point &&
          (action.kind === "click" || action.kind === "doubleClick") &&
          !hit.search
        )
          throw new VisualError("noTarget");
        if (!!hit.studio !== !!f.studio) throw new VisualError("access");
        if (
          !hit.label &&
          !hit.visual &&
          !hit.editable &&
          !hit.protected &&
          action.kind === "click" &&
          !/closebutton|zoombutton|minimizebutton/i.test(hit.role) &&
          !hit.launcher
        )
          throw new VisualError("noTarget");
        if (hit.visual) io.trace({ action: "locate", result: "visual" });
        if (
          !hit.protected &&
          action.kind === "type" &&
          !hit.editable &&
          !hit.search &&
          !hit.studio
        )
          throw new VisualError("noTarget");
        if (
          d.kind === "sendChat" &&
          (hit.application !== f.application || !hit.matchesDraft)
        )
          return { ok: false, error: "unverifiedDraft" };
        if (
          action.kind === "click" &&
          !hit.protected &&
          !hit.studio &&
          !hit.editable
        ) {
          // A visually identified menu item can be missed by a few pixels.
          // Re-observe instead of describing a technical miss as unsaved work.
          if (
            c.intent?.effect === "quit" &&
            !/menuitem/i.test(hit.role) &&
            !/退出|\b(?:exit|quit)\b/i.test(hit.label)
          )
            throw new VisualError("noTarget");
          if (
            d.kind === "click" &&
            c.draftReady &&
            !reviewedIntent &&
            (isSendControl(hit.label) || isSendControl(d.target))
          ) {
            reviewedIntent = true;
            await observe(
              "No click was sent. Ordinary click cannot submit. If this is the requested, verified recipient and draft, use sendChat. Otherwise respect the user’s scope.",
            );
            continue;
          }
        }
        if (
          direct?.purpose === "dock" &&
          action.kind === "click" &&
          menuOwner?.launcher
        ) {
          if (
            hit.dockOwner !== menuOwner.label ||
            !quitHit(c.intent, menuOwner, hit)
          )
            throw new VisualError("noTarget");
          action.dockOwner = menuOwner.label;
        }
        if (compose) {
          // SelfMe uses a bound DOM field, never an external pixel anchor.
          const ownField =
            f.studio &&
            hit.studio &&
            hit.editable &&
            !hit.protected &&
            !hit.visual &&
            !hit.launcher &&
            !hit.search &&
            hit.application === f.application &&
            compose.kind === "focusAndType" &&
            !compose.message &&
            ((hit.role === "draftfield" && f.studioDraft && f.windowToken) ||
              hit.role === "searchfield");
          if (!ownField && !canAnchorEditor(hit, f))
            throw new VisualError("noTarget");
        }
        if (
          action.kind === "key" &&
          d.kind === "key" &&
          !keyHitAllowed(action, hit, f)
        )
          throw new VisualError("noTarget", true);
        if (action.kind === "click" && quitHit(c.intent, menuOwner, hit))
          action.observeExit = true;
        if (action.kind === "click") {
          const effect = launcherEffect(hit, menuOwner, c.intent, d.target);
          if (
            effect === "satisfied" ||
            effect === "opposite" ||
            effect === "unconfirmed"
          ) {
            if (!rejected(d, "menu")) return { ok: false, error: "obscured" };
            await observe(
              effect === "unconfirmed"
                ? "The visible shortcut command could not be bound to the requested owner and intent. Re-read the user instruction and the actual menu. Ask which shortcut only if ambiguous."
                : "This command would reverse the requested state. Do not click it. Check for an already satisfied state or inspect a different available command.",
            );
            continue;
          }
          if (effect === "check" || effect === "uncheck" || effect === "invoke")
            d = {
              ...d,
              desiredState: effect === "invoke" ? null : effect === "check",
            };
        }
        const menu = menus.bind(hit, action, d, menuOwner, f);
        if (menu === "stale" || menu === "satisfied") {
          if (menu === "stale" && !rejected(d, "menu"))
            return { ok: false, error: "obscured" };
          if (menu === "satisfied")
            await observe(
              "Already at the desired state. Do not toggle. Check remaining goals.",
            );
          else
            await observe(
              "The target, owner or state could not be confirmed. Inspect the latest screen and aim at the actual control, using its exact label.",
            );
          continue;
        }
        if (
          action.kind === "type" &&
          action.text?.includes("\n") &&
          !action.documentText &&
          (!hit.multiline || !f.multiline)
        ) {
          if (!rejected(d, "multiline"))
            return { ok: false, error: "noTarget" };
          c.steps.push(
            "No input sent. That control does not support safe multiline insertion. Use the actual document editor, never a Return key.",
          );
          continue;
        }
        if (
          action.kind === "type" &&
          d.intent?.body === "observed" &&
          (!permittedField(hit) ||
            hit.application !== f.application ||
            !f.editing)
        )
          return { ok: false, error: "noTarget" };
        const guarded = risky(hit, action, d, c.intent, menuOwner, f);
        const explicitChoice = d.intent?.effect === "choice";
        const modalButton =
          f.dialogRef &&
          d.kind === "click" &&
          action.kind === "click" &&
          !hit.editable &&
          !hit.launcher &&
          !hit.search &&
          !hit.studio &&
          !cookieControl(hit.label);
        if (
          explicitChoice ||
          modalButton ||
          (guarded &&
            d.intent?.effect === "ordinary" &&
            matchesButton(d, hit, f))
        ) {
          // A separate decision reads the screen without seeing the
          // proposed answer. Its coordinates can never replace the first.
          if (
            c.recheck ||
            c.draftReady ||
            c.deliveryCheck ||
            !sameQuestion(c, f)
          )
            return { ok: false, error: "focus" };
          if (
            action.kind !== "click" ||
            !action.point ||
            !matchesButton(d, hit, f)
          ) {
            if (hit.protected) return blockedStep("manualAccess");
            if (!rejected(d, "unknownTarget"))
              return { ok: false, error: "noTarget" };
            c.steps.push(
              "The proposed choice did not match the native button. Check the exact full label and center. No action was taken.",
            );
            continue;
          }
          const identity = choiceIdentity(f);
          // A single native prompt cannot receive a second answer, even
          // if a later proposal points at a different button on it.
          const receipt = f.dialogRef
            ? JSON.stringify([f.application, f.dialogRef])
            : JSON.stringify([identity, hit.fence]);
          if (answered.has(receipt)) return { ok: false, error: "uncertain" };
          const review = bindChoice(
            parallel && parallel.pending === c.pending
              ? await parallel.read()
              : await io.plan(independentChoice(c, f), plannerSignal),
            f,
          );
          check();
          if (review.kind === "ask" && review.text.trim()) {
            if (
              c.pending?.subject === "choice" &&
              review.text.trim() === c.pending.question
            )
              return { ok: false, error: "ambiguous" };
            c.askedAbout = "choice";
            return {
              ok: true,
              outcome: { kind: "ask", text: review.text.trim() },
            };
          }
          if (review.kind === "handoff" && review.target === "access")
            return blockedStep("manualAccess");
          const point = screenPoint(f, review);
          if (!point || !verifiedChoice(c, d, hit, f, review))
            return { ok: false, error: "uncertain" };
          const second = await inspect(f, { kind: "click", point });
          if (second.fence !== hit.fence || !matchesButton(review, second, f))
            return { ok: false, error: "obscured" };
          action.choiceSurface = f.dialogRef ?? "";
          answered.add(receipt);
        } else if (guarded) {
          if (
            action.kind === "click" &&
            hit.webButton &&
            !hit.protected &&
            !hit.studio &&
            hit.application === f.application &&
            cookieControl(hit.label) === "consent" &&
            c.intent?.effect !== "cookies"
          ) {
            c.askedAbout = "cookies";
            return {
              ok: true,
              outcome: {
                kind: "ask",
                text:
                  c.locale === "zh-CN"
                    ? "是否接受这个网站的可选 Cookie？"
                    : "Allow optional cookies on this site?",
              },
            };
          }
          if (
            c.intent?.effect === "cookies" &&
            !hit.protected &&
            !hit.studio &&
            !hit.search
          ) {
            if (!rejected(d, "unknownTarget"))
              return { ok: false, error: "noTarget" };
            c.steps.push(
              "No click sent. Use only an explicit website cookie button with the full label. Never click a permission grant.",
            );
            continue;
          }
          // A coordinate landing on the editor or a neighbouring control
          // is a targeting error. It cannot require consent or transfer control.
          if (
            d.kind === "sendChat" &&
            !hit.protected &&
            !hit.studio &&
            !hit.launcher &&
            !hit.search &&
            hit.application === f.application &&
            !privateWindow(hit.application) &&
            hit.matchesDraft &&
            action.point
          ) {
            if (c.missedSend || !rejected(d, "draft"))
              return { ok: false, error: "unverifiedDraft" };
            c.missedSend = { x: d.x!, y: d.y! };
            onlyClicks = true;
            continue;
          }
          if (
            f.search &&
            this.search.owns(f) &&
            !hit.launcher &&
            !hit.protected
          ) {
            if (!rejected(d, "searchResult"))
              return { ok: false, error: "noTarget" };
            continue;
          }
          if (
            !hit.protected &&
            hit.editable &&
            !hit.studio &&
            !hit.search &&
            !hit.launcher &&
            (action.kind === "type" || action.kind === "click") &&
            addressControl(hit.label + " " + d.target)
          ) {
            if (!rejected(d, "webAddress"))
              return { ok: false, error: "webAddress" };
            continue;
          }
          if (
            action.kind === "rightClick" &&
            !hit.protected &&
            !hit.studio &&
            !hit.search &&
            !hit.launcher &&
            !hit.label &&
            hit.application === f.application &&
            !privateWindow(f.application)
          ) {
            if (!rejected(d, "surface"))
              return { ok: false, error: "noTarget" };
            continue;
          }
          const notice = controlNotice(hit.label);
          io.trace({ action: "inputGuard", result: notice });
          io.trace({ action: act, result: "protected" });
          // A guessed coordinate is not evidence of an authentication
          // barrier. Re-observe the prompt without turning off the mic.
          if (
            (notice === "manualClose" || notice === "manualAccess") &&
            d.kind === "click" &&
            (hit.role === "AXButton" || hit.role === "ControlType.Button") &&
            !hit.protected &&
            !hit.studio &&
            !f.studio &&
            !f.search &&
            !privateWindow(f.application) &&
            !c.recheck &&
            action.kind === "click"
          ) {
            if (choiceReplanned || !rejected(d, "unknownTarget"))
              return { ok: false, error: "noTarget" };
            choiceReplanned = true;
            await observe(
              "No click was sent. Inspect the prompt again. Match the literal visible button label to the actual user decision using choice, or ask for just the missing detail. Use handoff access only for private verification.",
            );
            continue;
          }
          if (hit.protected) return blockedStep("manualAccess");
          if (
            !hit.studio &&
            !hit.search &&
            !hit.launcher &&
            !privateWindow(hit.application) &&
            d.intent?.effect === "ordinary" &&
            !c.recheck &&
            !c.draftReady &&
            !awaitingSubmission &&
            !task.uncertain &&
            notice !== "manualAccess"
          ) {
            if (!rejected(d, "permission"))
              return { ok: false, error: "noTarget" };
            await observe(
              "This control cannot be used as proposed. Nothing was dispatched. Check for a different safe route to the same outcome, ask for a missing choice, or report a technical obstacle. Never bypass a guard or retry a protected action.",
            );
            continue;
          }
          // A guarded menu item or a wrong target does not establish
          // a private step. Keep listening without authorizing the input.
          return notice === "manualAccess" || notice === "handoff"
            ? { ok: false, error: "noTarget" }
            : blockedStep(notice);
        }
        if (d.kind === "sendChat" && action.point) {
          if (
            !onlyClicks &&
            !c.intent?.pointerOnly &&
            hit.canReturn &&
            !this.typed?.visual &&
            f.editing
          ) {
            // Return is sent to the verified focused editor. Do not bind a
            // keyboard event to a button's volatile icon/label AX identity.
            const submit: VisualInput = {
              kind: "key",
              key: "SubmitDraft",
              useReturn: true,
              expectedDraft: action.expectedDraft,
            };
            const editor = await inspect(f, submit);
            if (
              editor.application === f.application &&
              !editor.protected &&
              !editor.studio &&
              !risky(editor, submit, d, c.intent, menuOwner, f)
            ) {
              hit = editor;
              delete action.point;
              Object.assign(action, submit);
            }
          }
          if (action.point && !action.useReturn) io.prepare?.(action.point);
        }
        if (action.useReturn) act = "key";
        io.activity(turn, true);
        io.trace({ action: act, result: "started" });
        if (action.point && !action.useReturn) {
          if (
            !(await io.aim(
              action.point,
              act === "click" || act === "doubleClick" || act === "hold",
              valid,
            ))
          )
            throw new VisualError("pointer");
          check();
        }
        // Always sample again after aiming. The renderer never carries an
        // observation token across an interruption, focus change or new frame.
        if (await waitForDraft()) {
          stamp = undefined;
          await observe(
            "Discard the old target after input changed. No click was sent.",
          );
          continue;
        }
        this.inFlight = undefined;
        let fresh = await this.frame(true);
        check();
        // The OS can briefly publish the field alone while rebuilding its
        // results. Don't hand the planner a stale row or press Return blind.
        if (action.selectedLaunch && this.search.owns(f)) {
          for (
            let n = 0;
            n < 3 &&
            !fresh.selectedApp &&
            fresh.search &&
            !fresh.held &&
            fresh.stamp === f.stamp &&
            fresh.focus === f.focus;
            n++
          ) {
            this.inFlight = undefined;
            await sleep(80, signal);
            fresh = await this.frame(true);
            check();
          }
        }
        const change = inputChange(f, fresh);
        if (change === "input") throw new VisualError("takeover");
        if (change === "held" || change === "observe" || change === "changed") {
          if (change === "changed" && (io.changed?.(f, fresh) ?? true))
            throw new VisualError("takeover");
          stamp = fresh.stamp;
          await observe(
            "User clicked or focused a field. No input was sent. Re-evaluate current state before acting.",
          );
          continue;
        }
        if (
          !!f.studio !== !!fresh.studio ||
          (f.studio && f.windowToken !== fresh.windowToken) ||
          f.focus !== fresh.focus ||
          (f.windowRef && fresh.windowRef && f.windowRef !== fresh.windowRef) ||
          (f.windowBounds &&
            fresh.windowBounds &&
            !sameDisplay(f.windowBounds, fresh.windowBounds)) ||
          !sameDisplay(f.bounds, fresh.bounds) ||
          fresh.search !== f.search
        )
          throw new VisualError("focus");
        if (
          action.selectedLaunch &&
          (!fresh.selectedApp ||
            fresh.selectedApp.name !== action.selectedLaunch ||
            (local &&
              (!searched || !launcherMatches(fresh.selectedApp, searched))) ||
            fresh.selectedApp.x !== f.selectedApp?.x ||
            fresh.selectedApp.y !== f.selectedApp?.y)
        ) {
          throw new VisualError("obscured");
        }
        if (
          (action.kind === "type" || action.key === "ClearEditor") &&
          f.editorRef &&
          fresh.editorRef !== f.editorRef
        )
          throw new VisualError("focus");
        if (series && !sameSeriesWindow(series.origin, fresh))
          throw new VisualError("focus");
        if (
          action.windowRef &&
          (fresh.windowRef !== action.windowRef ||
            !fresh.windowArea ||
            !action.origin ||
            !sameDisplay(fresh.windowArea, action.origin))
        )
          throw new VisualError("focus");
        if (
          action.dropFence &&
          action.end &&
          (await inspect(fresh, { kind: "move", point: action.end })).fence !==
            action.dropFence
        )
          throw new VisualError("obscured");
        if (action.choiceSurface !== undefined) {
          if (
            choiceIdentity(f) !== choiceIdentity(fresh) ||
            !sameQuestion(c, fresh) ||
            (!f.dialogRef && io.effect?.(f, fresh))
          )
            throw new VisualError("focus");
          const again = await inspect(fresh, action);
          if (again.fence !== hit.fence || !matchesButton(d, again, fresh))
            throw new VisualError("obscured");
        }
        if (action.end && !io.stable(f, fresh, action.end))
          throw new VisualError("obscured");
        if (action.point && !io.stable(f, fresh, action.point))
          throw new VisualError("obscured");
        check();
        if (
          hit.visual &&
          !action.useReturn &&
          action.point &&
          action.kind === "click"
        ) {
          // An app can publish its accessibility tree while the pointer
          // travels. Re-bind a still-visible pixel to the newly exposed
          // control, then apply the same checks. Never replay an event.
          const updated = await io.hit(fresh, action);
          check();
          if (updated.fence !== hit.fence) {
            if (
              updated.application !== hit.application ||
              updated.launcher ||
              updated.search ||
              updated.studio ||
              (compose && !updated.editable && !updated.visual) ||
              risky(updated, action, d, c.intent, menuOwner, fresh)
            )
              throw new VisualError("obscured");
            hit = updated;
          }
        }
        if (
          expectedEditor &&
          (!hit.editable ||
            !fresh.editing ||
            !fresh.editorBounds ||
            !containsPoint(fresh.editorBounds, expectedEditor) ||
            fresh.windowToken !== f.windowToken)
        )
          throw new VisualError("focus");
        if (
          action.editorPoint &&
          (!io.stable(f, fresh, action.editorPoint) ||
            (action.verifiedPixels &&
              io.editorChanged?.(f, fresh, action.editorPoint)))
        )
          throw new VisualError("obscured");
        if (d.kind === "sendChat") {
          if (
            (!fresh.editing && !action.verifiedPixels) ||
            fresh.application !== f.application ||
            !this.typed ||
            this.typed.text !== action.expectedDraft ||
            Date.now() >= this.typed.expires
          )
            throw new VisualError("unverifiedDraft");
        }
        if (
          d.kind === "sendChat" &&
          (fresh.windowRef ?? fresh.windowToken) !==
            (f.windowRef ?? f.windowToken)
        )
          return { ok: false, error: "unverifiedDraft" };

        const closeClick =
          action.choiceSurface === undefined &&
          closeFallback &&
          action.kind === "click" &&
          (/closebutton/iu.test(hit.role) ||
            /^(?:关闭(?:当前)?(?:窗口)?|關閉(?:視窗)?|close(?: (?:this )?window)?)$/iu.test(
              (hit.label || d.target).trim(),
            ));
        if (
          closeClick &&
          closeFallback &&
          (fresh.application !== closeFallback.app ||
            hit.application !== closeFallback.app ||
            fresh.windowRef !== closeFallback.ref)
        )
          return { ok: false, error: "focus" };
        // Consume before dispatch. An interruption can arrive before the
        // native acknowledgement. No later turn may replay this input.
        if (d.kind === "sendChat") {
          submissionProof = this.typed;
          this.drafts.markSubmission();
        }
        this.drafts.clear();
        dispatched = true;
        if (this.active?.id === turn) this.active.unanswered = undefined;
        io.activity(turn, true, undefined, true);
        const issued = task.issue(action.windowOp ?? action.key ?? action.kind);
        const [result] = await Promise.all([
          io.input(fresh, action, hit).then((r) => {
            if (
              !r ||
              typeof r.stamp !== "string" ||
              !r.stamp ||
              !task.settle(issued, "delivered")
            )
              throw new VisualError("uncertain");
            return r;
          }),
          action.end
            ? io.aim(action.end, false, valid).catch(() => false)
            : Promise.resolve(true),
        ]);
        check();
        menus.committed(menu);
        // Retire the answered question and its one-use surface binding.
        // An independent choice review receives neither these words nor
        // the old dialog. The remaining task still needs its verbatim input.
        if (action.choiceSurface !== undefined) {
          if (c.pending)
            c.taskInputs = [c.pending.request, ...c.pending.replies];
          c.pending = undefined;
          choiceReplanned = false;
        }
        rejectedSinceInput = false;
        task.dispatchedFrom(fresh);
        awaitingSite = false;
        // Record the acknowledged write before the first settling delay.
        // A new voice fragment may cancel observation during that delay.
        if (
          action.kind === "type" &&
          d.message &&
          action.text &&
          !form &&
          action.fieldCheck === undefined &&
          !fresh.search &&
          !fresh.studio &&
          (hit.visual
            ? action.editorPoint && fresh.windowBounds
            : fresh.editing)
        ) {
          this.drafts.record(
            io,
            fresh,
            result.stamp,
            action.text,
            d.message,
            hit.visual ? action.editorPoint : undefined,
            true,
          );
        }
        if (action.kind === "type") insertionMisses = editorRefreshes = 0;
        if (action.key === "ClearEditor")
          clearedEditors.add(this.editorIdentity(f) ?? "");
        if (
          !compose &&
          !raiseFor &&
          (!needsInsertion || action.kind === "type")
        ) {
          routes.advanced();
          c.attempts = undefined;
        }
        if (action.focusOnly && hit.focusRef && action.point) {
          this.inFlight = undefined;
          io.activity(turn, false, true);
          io.trace({ action: act, result: "done", ms: Date.now() - t });
          if (firstAction) {
            io.trace({
              action: "firstAction",
              result: "done",
              ms: Date.now() - start,
            });
            firstAction = false;
          }
          stamp = result.stamp;
          previous = f;
          previousKind = action.kind;
          c.steps.push(
            "Only brought the visible window forward. No click or text was sent to a control. Inspect this foreground window and complete the request.",
          );
          lastAction = "";
          needsInsertion = !!raiseFor;
          lastEditor = undefined;
          this.lastInsertion = undefined;
          const end = performance.now() + 1050;
          do {
            await sleep(85, signal);
            check();
            this.inFlight = undefined;
            transition = await this.frame(true);
            check();
            if (transition.stamp !== stamp || transition.held)
              throw new VisualError("takeover");
            if (transition.windowRef === hit.focusRef) break;
          } while (performance.now() < end);
          if (
            transition.windowRef !== hit.focusRef ||
            !sameDisplay(f.bounds, transition.bounds)
          )
            return { ok: false, error: "focus" };
          if (raiseFor)
            raisedEditor = {
              step: raiseFor,
              point: action.point,
              stamp,
              ref: hit.focusRef,
              bounds: f.bounds,
            };
          continue;
        }
        if (closeClick && closeFallback) {
          this.inFlight = undefined;
          io.activity(turn, false, true);
          io.trace({ action: act, result: "done", ms: Date.now() - t });
          const closed = await confirmMenuClose(closeFallback.ref);
          if (closed.ok) {
            if (!task.compound) return closed;
            completedWindows.add("closeWindow:" + closeFallback.ref);
            c.steps.push(
              "The target window closed. Continue with the remaining outcomes without closing it again.",
            );
            closeFallback = undefined;
            verifiedGesture = true;
            c.recovery = undefined;
          } else pendingClose = closeFallback;
          stamp = result.stamp;
          previous = f;
          previousKind = action.kind;
          continue;
        }
        if (action.kind === "window" && windowStep) {
          io.activity(turn, false, true);
          this.inFlight = undefined;
          if (firstAction) {
            io.trace({
              action: "firstAction",
              result: "done",
              ms: Date.now() - start,
            });
            firstAction = false;
          }
          if (!result.verified) {
            io.trace({ action: "verify", result: "uncertain" });
            if (windowStep.windowOp !== "closeWindow")
              return { ok: false, error: "uncertain" };
            pendingClose = { ref: windowStep.windowRef, app: f.application };
            completedWindows.add(
              windowStep.windowOp + ":" + windowStep.windowRef,
            );
            stamp = result.stamp;
            previous = f;
            previousKind = action.kind;
            continue;
          }
          completedWindows.add(
            windowStep.windowOp + ":" + windowStep.windowRef,
          );
          io.trace({ action: "window", result: "done", ms: Date.now() - t });
          io.trace({ action: "verify", result: "done" });
          if (!task.compound) return { ok: true, outcome: { kind: "done" } };
          stamp = result.stamp;
          previous = f;
          previousKind = action.kind;
          verifiedGesture = true;
          c.recovery = undefined;
          c.steps.push(
            windowStep.windowOp +
              " verified on " +
              f.application +
              ". Do not repeat. Continue only remaining requested steps.",
          );
          continue;
        }
        if (d.kind === "sendChat") {
          chatSent = true;
          this.drafts.clear();
          sentOrigin = fresh;
          c.deliveryCheck = {
            sentText: action.expectedDraft!,
            retry: false,
            recipient: d.message?.recipient,
            audience: d.message?.audience,
          };
          io.trace({ action: "delivery", result: "started" });
        }
        if (action.useReturn || action.kind === "key")
          io.trace({ action: "keyboardPath", result: "done" });
        if (action.kind === "key" && d.kind === "key") {
          if (
            d.key === "KeySequence" ||
            d.key === "Undo" ||
            d.key === "Redo" ||
            d.key === "NewTab"
          )
            awaitingKeyEffect = d.key;
          if (d.text && ["Tab", "ShiftTab", "Find"].includes(d.key!)) {
            keyValue = { origin: fresh, stamp: result.stamp, step: d };
            needsInsertion = true;
          }
        }
        if (form) {
          form.stamp = result.stamp;
          form.phase =
            action.kind === "key"
              ? "tab"
              : action.kind === "click"
                ? "clicked"
                : "verify";
        }
        if (action.kind === "type") shortcutInput = false;
        check();
        if (outstanding) {
          outstanding.remaining.shift();
          if (outstanding.remaining.length) nextSeries = series;
          else {
            outstanding = undefined;
            io.trace({ action: "actionGroup", result: "done" });
          }
        }
        if (d.kind === "enterApp") entryTried = true;
        if (action.kind === "search") {
          this.search.begin(action.text!, result.stamp, !!action.replaceSearch);
          if (action.replaceSearch)
            io.trace({ action: "queryChange", result: "done" });
          finishedSearch = false;
          searchResampled = false;
          searched = c.intent?.effect === "open" ? action.text : undefined;
        } else if (f.search) this.search.clear();
        lastEditor =
          action.kind === "click" && action.point && canAnchorEditor(hit, f)
            ? { point: action.point, frame: fresh, stamp: result.stamp }
            : undefined;
        this.lastInsertion = undefined;
        if (action.kind === "type") {
          needsInsertion = false;
          if (
            requestedDelivery(c) &&
            (d.message || (action.fieldCheck === undefined && !form))
          )
            awaitingSubmission = true;
        }
        verifiedGesture = action.kind === "drag" && result.verified === true;
        if (compose && action.point) needsInsertion = true;
        if (compose && action.point)
          pendingComposition = {
            step: compose,
            visual: !!hit.visual,
            point: action.point,
            frame: fresh,
            stamp: result.stamp,
          };
        if (d.kind === "quitApp") quitting = hit.application;
        if (local && direct)
          io.trace({
            action:
              direct.purpose === "quit"
                ? "localQuit"
                : direct.purpose === "open" || direct.purpose === "activate"
                  ? "localOpen"
                  : direct.purpose === "dock"
                    ? "dockMenu"
                    : "profileEntry",
            result: "done",
          });
        if (action.kind === "type")
          io.trace({
            action: "editor",
            result: hit.visual ? "visual" : "accessibility",
          });
        if (
          action.point &&
          !action.useReturn &&
          ["click", "doubleClick", "rightClick"].includes(action.kind)
        )
          io.feedback?.(action.point);
        if (action.kind === "click" && quitHit(c.intent, menuOwner, hit))
          quitting = menuOwner?.launcher ? menuOwner.label : hit.application;
        menuOwner =
          action.kind === "rightClick"
            ? hit
            : hit.submenu || action.kind === "move"
              ? menuOwner
              : undefined;
        observeAgain = 0;
        stamp = result.stamp;
        c.recovery = undefined;
        lastMiss = undefined;
        previousKind = action.kind;
        verify = false;
        previous = f;
        stale = 0;
        if (firstAction) {
          io.trace({
            action: "firstAction",
            result: "done",
            ms: Date.now() - start,
          });
          firstAction = false;
        }
        io.activity(turn, false, true);
        if (action.kind !== "drag")
          io.trace({ action: act, result: "done", ms: Date.now() - t });
        c.steps.push(
          JSON.stringify({
            sent: d.kind === "sendChat" ? "sendChat" : action.kind,
            target: d.target,
            query: action.kind === "search" ? action.text : undefined,
            key: action.useReturn ? "VerifiedReturn" : action.key,
            deltaY: action.deltaY,
            x: d.x,
            y: d.y,
            check:
              "Verify using the new frame. Never replay an uncertain action.",
          }),
        );
        if (
          quitting &&
          result.exited &&
          !task.compound &&
          direct &&
          ["dock", "quit"].includes(direct.purpose)
        ) {
          io.trace({ action: "verify", result: "done" });
          return { ok: true, outcome: { kind: "done" } };
        }
        // Never reuse a sample that started before this input.
        this.inFlight = undefined;
        // Check the real transition locally before paying for another decision.
        // Immediate feedback doesn't need the whole launch delay. Slow launchers
        // get a short settling window, with no repeated clicks or model calls.
        const launching =
          action.kind === "search" || hit.launcher || !!quitting;
        const settle = chatSent
          ? 850
          : action.kind === "drag"
            ? 520
            : launching
              ? 810
              : action.kind === "move"
                ? 80
                : 275;
        // A button's focus ring can change before the view it opens.
        // A fast pointer does not make that view load faster. Spend only
        // a fraction of the last decision time waiting for meaningful
        // feedback instead of asking the planner about the previous view.
        const waitForView =
          action.kind === "click" &&
          d.kind === "click" &&
          !launching &&
          !chatSent &&
          !nextSeries &&
          !pendingComposition &&
          !form &&
          !hit.editable &&
          !hit.submenu &&
          !f.menu?.length &&
          d.desiredState == null &&
          !!io.changed &&
          decisionMs > 0;
        const budget = waitForView ? Math.min(720, decisionMs / 6) : 0;
        const until = performance.now() + Math.max(settle * pace, budget);
        await sleep(
          action.kind === "rightClick"
            ? 285
            : Math.round(
                (chatSent ? 285 : launching ? 170 : Math.min(settle, 118)) *
                  pace,
              ),
          signal,
        );
        if (action.kind !== "move") {
          while (valid()) {
            this.inFlight = undefined;
            try {
              transition = await this.frame(true);
            } catch (err) {
              if (
                err instanceof VisualError &&
                (err instanceof AccessPrompt ||
                  ["expired", "locked", "cancelled"].includes(err.code))
              )
                throw err;
              break;
            }
            check();
            if (
              transition.held ||
              transition.stamp !== stamp ||
              (transition.focus !== f.focus &&
                (!waitForView ||
                  transition.editing ||
                  transition.windowRef !== f.windowRef ||
                  transition.application !== f.application)) ||
              transition.search !== f.search ||
              performance.now() >= until ||
              (action.kind === "drag" && action.point && action.end
                ? verifiedGesture ||
                  (io.dragChanged?.(
                    fresh,
                    transition,
                    action.point,
                    action.end,
                  ) ??
                    io.effect?.(fresh, transition) ??
                    fresh.jpeg !== transition.jpeg)
                : transition.jpeg !== f.jpeg &&
                  (!(nextSeries || chatSent) ||
                    io.effect?.(f, transition) !== false) &&
                  (!(launching || waitForView) ||
                    io.changed?.(f, transition) !== false))
            )
              break;
            await sleep(Math.round(92 * pace), signal);
          }
        }
        if (action.kind === "drag" && action.point && action.end) {
          if (transition && (transition.stamp !== stamp || transition.held))
            throw new VisualError("takeover");
          verifiedGesture =
            verifiedGesture ||
            !!(
              transition &&
              f.focus === transition.focus &&
              (io.dragChanged?.(fresh, transition, action.point, action.end) ??
                io.effect?.(fresh, transition) ??
                fresh.jpeg !== transition.jpeg)
            );
          io.trace({
            action: "drag",
            result: verifiedGesture ? "done" : "uncertain",
            ms: Date.now() - t,
          });
          if (!verifiedGesture) return { ok: false, error: "uncertain" };
        }
        if (
          action.kind === "search" &&
          !c.recheck &&
          !c.pending &&
          io.platform === "darwin"
        ) {
          // Spotlight can reveal the field long before its selected row.
          const until = performance.now() + (action.replaceSearch ? 950 : 600);
          while (
            transition?.search &&
            !transition.held &&
            transition.stamp === stamp &&
            !transition.selectedApp &&
            performance.now() < until
          ) {
            await sleep(85, signal);
            this.inFlight = undefined;
            transition = await this.frame(true);
            check();
          }
        }
        if (
          transition &&
          action.kind === "click" &&
          action.point &&
          d.kind === "click" &&
          canVerify(d, "ordinary") &&
          d.desiredState != null &&
          hit.toggleRef &&
          hit.checked === !d.desiredState &&
          !transition.held &&
          transition.stamp === stamp &&
          transition.windowRef === fresh.windowRef &&
          sameSurface(fresh, transition)
        ) {
          // A checkbox can repaint before its accessibility value changes.
          // Re-read the exact control. Never treat a changed image as success.
          const current = await readBack(transition, action);
          if (
            current &&
            current.toggleRef === hit.toggleRef &&
            current.role === hit.role &&
            menus.bind(current, action, d, undefined, transition) ===
              "satisfied"
          )
            return verified();
        }
        const launched =
          local && hit.launcher && io.platform === "darwin" && io.resolve
            ? finishedSearch &&
              f.search &&
              hit.search &&
              action.kind === "doubleClick"
              ? searched
              : direct?.purpose === "open" && action.kind === "click"
                ? direct.name
                : undefined
            : undefined;
        if (launched) {
          const icon = visibleApp(f, launched, "any");
          const ready = await this.openedWindow(
            transition,
            launched,
            stamp,
            signal,
            check,
            icon?.running !== true,
          );
          transition = ready.frame;
          // Opening a launcher binds only that action. The application may
          // reveal a new decision point, never infer a follow-on click from
          // a label (even if the label includes the application's name).
          if (task.compound || ready.target) {
            direct = undefined;
            c.steps.push(
              "The selected application is now in front. Check the new view. Nothing has been clicked in this window. Decide from the request and scene whether another action is needed.",
            );
            continue;
          }
          io.trace({ action: "verify", result: "done" });
          return { ok: true, outcome: { kind: "done" } };
        }
        if (
          direct?.purpose === "entry" &&
          !task.compound &&
          d.kind === "enterApp" &&
          transition?.windowBounds &&
          transition.application === f.application &&
          transition.stamp === stamp &&
          !transition.held &&
          io.resolve &&
          io.effect?.(f, transition) &&
          !io.stable(f, transition, action.point!)
        ) {
          const remaining = await io.resolve(transition, {
            kind: "entry",
            name: f.application,
          });
          check();
          if (!remaining) {
            io.trace({ action: "verify", result: "done" });
            return { ok: true, outcome: { kind: "done" } };
          }
        }
        if (
          action.kind === "type" &&
          !d.message &&
          !form &&
          !f.search &&
          transition &&
          transition.stamp === stamp &&
          transition.application === f.application &&
          !transition.held &&
          f.editorRef &&
          f.editorRef === transition.editorRef &&
          (io.effect?.(f, transition) ?? transition.jpeg !== f.jpeg)
        ) {
          const identity = this.editorIdentity(transition);
          if (identity)
            this.lastInsertion = {
              identity,
              stamp,
              expires: Date.now() + 60_000,
            };
          if (
            identity &&
            fresh.studio &&
            transition.studio &&
            fresh.windowToken === transition.windowToken &&
            hit.role === "draftfield" &&
            result.verified &&
            (d.intent?.body === "literal" || d.intent?.body === "authored") &&
            canVerify(d, "ordinary")
          )
            return verified();
        }
        if (
          action.kind === "type" &&
          !form &&
          action.fieldCheck === undefined &&
          action.text &&
          transition &&
          (transition.editing || (!!action.editorPoint && hit.visual)) &&
          !f.studio &&
          !f.search &&
          transition.application === f.application &&
          transition.stamp === stamp &&
          !transition.held &&
          (!hit.visual ||
            (!!action.editorPoint &&
              io.editorChanged?.(f, transition, action.editorPoint) ===
                true)) &&
          (io.effect?.(f, transition) ?? transition.jpeg !== f.jpeg)
        ) {
          this.drafts.record(
            io,
            transition,
            transition.stamp,
            action.text,
            d.message,
            hit.visual ? action.editorPoint : undefined,
          );
          if (
            !d.message &&
            (d.intent?.body === "literal" ||
              d.intent?.body === "observed" ||
              d.intent?.body === "authored") &&
            canVerify(d, "ordinary", true) &&
            permittedField(hit) &&
            transition.editing &&
            hit.fence &&
            sameSurface(fresh, transition)
          ) {
            // Only exact equality to the entire requested field value counts.
            // The native helper returns one boolean, never the field contents.
            const observed = await readBack(transition, {
              kind: "type",
              fieldCheck: action.text,
            });
            if (
              observed?.valueMatches &&
              observed.fence === hit.fence &&
              observed.application === transition.application &&
              permittedField(observed)
            )
              return verified(true);
          }
        } else if (action.kind === "type" && transition) {
          this.drafts.clear();
        }
      } catch (e) {
        const receipt = task.lastReceipt;
        if (receipt?.state === "attempted") {
          const safe = e instanceof VisualError && e.beforeInput;
          task.settle(receipt, safe ? "notSent" : "uncertain");
          if (!safe) io.trace({ action: "delivery", result: "unknown" });
        }
        check();
        nextSeries = undefined;
        if (e instanceof AccessPrompt) return blockedStep("manualAccess");
        const code = e instanceof VisualError ? e.code : "window";
        if (action.kind === "window") {
          if (
            (!dispatched || (e instanceof VisualError && e.beforeInput)) &&
            !windowMiss &&
            ["noTarget", "obscured"].includes(code)
          ) {
            windowMiss = true;
            if (windowStep?.windowOp === "closeWindow")
              closeFallback = { ref: windowStep.windowRef, app: f.application };
            await observe(
              "No window operation was sent. Inspect the window controls or top File or Window menu. Choose a different visible route. Never substitute Quit. Resolve prompts only using the user’s actual choice.",
            );
            continue;
          }
          if (
            dispatched &&
            !["takeover", "locked", "expired", "cancelled"].includes(code)
          )
            return { ok: false, error: "uncertain" };
        }
        if (form) return { ok: false, error: code };
        if (
          action.kind === "type" &&
          d.kind !== "sendChat" &&
          !f.search &&
          !f.studio &&
          action.fieldCheck === undefined &&
          !shortcutInput &&
          !awaitingSubmission &&
          !c.deliveryCheck &&
          (code === "obscured" || code === "focus" || code === "noTarget") &&
          (!dispatched || (e instanceof VisualError && e.beforeInput)) &&
          editorRefreshes++ < 2
        ) {
          // A caret may be transient while an editor loads. Only a proven
          // pre-input failure can be reconsidered. Never replay partial text.
          check();
          this.inFlight = undefined;
          const next = await this.frame(true);
          check();
          if (next.stamp !== f.stamp || next.held || io.composing?.())
            return { ok: false, error: "takeover" };
          if (
            next.application !== f.application ||
            (f.windowRef && next.windowRef !== f.windowRef) ||
            next.search ||
            next.dialogRef ||
            next.studio
          )
            return { ok: false, error: "focus" };
          io.trace({ action: "focusRecovery", result: "started" });
          pendingComposition = undefined;
          raisedEditor = undefined;
          lastEditor = undefined;
          this.lastInsertion = undefined;
          if (!rejected(d, "field")) return { ok: false, error: "noTarget" };
          await observe(
            "No text was dispatched. The previous editor binding expired. Inspect the actual focused field, or use focusAndType on the current intended editable area. Preserve the requested data and continue the task.",
          );
          continue;
        }
        if (
          action.kind === "type" &&
          dispatched &&
          code === "focus" &&
          !(e instanceof VisualError && e.beforeInput)
        )
          return { ok: false, error: "uncertain" };
        if (
          d.kind === "sendChat" &&
          dispatched &&
          !(e instanceof VisualError && e.beforeInput)
        ) {
          // An unknown outcome must consume the draft, even across later turns.
          this.drafts.clear();
          io.trace({ action: "delivery", result: "unknown" });
          return {
            ok: false,
            error:
              code === "takeover" || code === "cancelled" ? code : "uncertain",
          };
        }
        if (
          d.kind === "sendChat" &&
          action.useReturn &&
          !onlyClicks &&
          e instanceof VisualError &&
          e.beforeInput &&
          (code === "noTarget" || code === "obscured")
        ) {
          if (submissionProof) this.drafts.restoreUndispatched(submissionProof);
          onlyClicks = true;
          c.steps.push(
            "The send shortcut changed before dispatch. Nothing was sent. Verify the same draft and use the visible button with sendChat.",
          );
          io.trace({ action: "keyboardPath", result: "alternative" });
          continue;
        }
        if (
          action.kind === "key" &&
          d.kind === "key" &&
          (!dispatched || (e instanceof VisualError && e.beforeInput)) &&
          code === "noTarget" &&
          ++shortcutMisses <= 2
        ) {
          avoidKey = true;
          io.trace({ action: "keyboardPath", result: "alternative" });
          c.steps.push(
            "No keyboard input dispatched. Use visible individual controls instead. Do not try the same shortcut again.",
          );
          continue;
        }
        if (
          dispatched &&
          e instanceof VisualError &&
          e.beforeInput &&
          d.kind !== "sendChat" &&
          d.kind !== "quitApp" &&
          !menuOwner &&
          (action.kind === "click" ||
            action.kind === "doubleClick" ||
            action.kind === "rightClick" ||
            action.kind === "drag" ||
            action.kind === "hold")
        ) {
          dispatched = false;
          io.trace({ action: "targetRefresh", result: "rejected" });
        }
        io.trace({
          action: act,
          result:
            code === "takeover" ||
            code === "pointer" ||
            code === "obscured" ||
            code === "focus" ||
            code === "noTarget" ||
            code === "unverifiedDraft"
              ? code
              : "unknown",
          ms: Date.now() - t,
        });
        if (
          !dispatched &&
          local &&
          direct?.purpose === "entry" &&
          d.kind === "enterApp" &&
          !entryTried &&
          !entryResampled &&
          io.resolve &&
          code === "obscured"
        ) {
          // AX may already expose the new entry button while the screenshot
          // still shows the previous launch frame. Re-locate just the exact
          // branded button, without opening the app a second time.
          entryResampled = true;
          await observe(
            "The landing page changed before input. No entry was pressed.",
          );
          const next = await this.frame(true);
          check();
          if (next.stamp !== f.stamp || next.held)
            throw new VisualError("takeover");
          if (
            next.application !== f.application ||
            next.focus !== f.focus ||
            next.windowRef !== f.windowRef ||
            !next.windowBounds ||
            next.studio ||
            next.search ||
            !sameDisplay(next.bounds, f.bounds)
          )
            throw new VisualError("focus");
          const button = await io.resolve(next, {
            kind: "entry",
            name: next.application,
          });
          check();
          if (
            !button ||
            button.label !== d.target ||
            !entryAllowed(c.intent, next, button.label)
          )
            return { ok: false, error: "noTarget" };
          transition = next;
          pendingEntry = {
            step: baseStep("enterApp", button.label, inImage(next, button)),
            focus: next.focus,
            stamp: next.stamp,
          };
          continue;
        }
        if (
          !dispatched &&
          f.search &&
          !!action.selectedLaunch &&
          this.search.owns(f) &&
          !searchResampled &&
          code === "obscured"
        ) {
          // Search results can settle while the pointer is travelling. Only
          // select the same application from a fresh, still-owned search.
          searchResampled = true;
          finishedSearch = false;
          io.trace({ action: "targetRefresh", result: "started" });
          await observe(
            "The selected app moved before input. No click sent. Check the new search result before continuing.",
          );
          continue;
        }
        if (
          !dispatched &&
          local &&
          (direct?.purpose === "open" ||
            direct?.purpose === "activate" ||
            (direct?.purpose === "dock" &&
              action.kind === "rightClick" &&
              !menuOwner)) &&
          launcherResamples < (code === "obscured" ? 3 : 1) &&
          (code === "obscured" || code === "noTarget")
        ) {
          // The Dock can still be bouncing on the second observation.
          // Only a proven pre-input miss may rebind. observe() backs off
          // 100, 200, then 300 ms and discards each previous coordinate.
          launcherResamples++;
          if (direct.purpose === "dock") pendingDock = direct.step;
          else {
            pendingLaunch = baseStep(
              direct.purpose === "activate" ? "activateApp" : "openApp",
              direct.name,
            );
            direct = undefined;
          }
          io.trace({ action: "targetRefresh", result: "started" });
          await observe(
            "The launcher moved before dispatch. Check the requested application on the latest screen.",
          );
          continue;
        }
        if (
          !dispatched &&
          d.kind === "quitApp" &&
          code === "noTarget" &&
          !keyboardQuitFallback
        ) {
          keyboardQuitFallback = true;
          const dock = f.launchers?.filter(
            (i) => i.running && matchesFront(f, i.name),
          );
          if (dock?.length === 1) {
            direct = {
              step: baseStep("rightClick", dock[0].name, dock[0]),
              purpose: "dock",
              name: dock[0].name,
            };
            pendingDock = direct.step;
          } else
            c.steps.push(
              "No confirmed normal Quit shortcut. No input dispatched. Inspect visible app menu or Dock.",
            );
          continue;
        }
        if (
          (!dispatched || (e instanceof VisualError && e.beforeInput)) &&
          action.kind === "type" &&
          code === "noTarget"
        ) {
          io.trace({ action: "editor", result: "inaccessible" });
          lastEditor = undefined;
          if (!rejected(d, "field")) return { ok: false, error: code };
          continue;
        }
        if (
          dispatched &&
          action.kind === "search" &&
          code === "unavailable" &&
          e instanceof VisualError &&
          e.beforeInput &&
          stale++ < 1
        ) {
          searchUnavailable = true;
          c.steps.push(
            "System search did not open. Check the display. Do not type unless you see the right field. Try a visible app icon instead.",
          );
          lastAction = "";
          continue;
        }
        if (
          !dispatched &&
          ["noTarget", "obscured"].includes(code) &&
          stale++ < 2
        ) {
          if (
            lastMiss &&
            lastMiss.kind === action.kind &&
            (!action.point ||
              (lastMiss.point &&
                Math.hypot(
                  lastMiss.point.x - action.point.x,
                  lastMiss.point.y - action.point.y,
                ) < 6))
          )
            return { ok: false, error: code };
          lastMiss = action;
          c.recovery = {
            x: d.x ?? -1,
            y: d.y ?? -1,
            target: d.target,
            reason: code,
          };
          io.trace({
            action: "locate",
            result: located ? "unlabelled" : "missed",
          });
          lastAction = "";
          if (
            !rejected(
              d,
              f.search
                ? "searchResult"
                : code === "obscured"
                  ? "changed"
                  : "surface",
            )
          )
            return { ok: false, error: code };
          continue;
        }
        if (!dispatched && code === "takeover") {
          const latest = await this.frame(true);
          check();
          const change = inputChange(f, latest);
          if (
            change === "observe" ||
            change === "held" ||
            (change === "changed" && io.changed?.(f, latest) === false)
          ) {
            stamp = latest.stamp;
            await observe(
              "Previous hit no longer valid. Nothing was sent. Re-evaluate.",
            );
            continue;
          }
        }
        if (!located && code === "focus" && stale++ < 2) {
          const fresh = await this.frame(true);
          check();
          const change = inputChange(f, fresh);
          if (
            change === "input" ||
            (change === "changed" && io.changed?.(f, fresh) !== false)
          )
            throw new VisualError("takeover");
          if (fresh.focus === f.focus && sameDisplay(fresh.bounds, f.bounds))
            throw new VisualError("focus");
          if (
            action.kind === "type" &&
            !f.editing &&
            fresh.editing &&
            fresh.application === f.application &&
            fresh.stamp === f.stamp
          ) {
            await observe(
              "The application has just exposed its text editor. No typing occurred. Type now if it is the intended editor.",
            );
            continue;
          }
          await observe(
            "The screen changed before the target check. Nothing was sent. Reassess the new window before continuing.",
          );
          continue;
        }
        if (code === "access") {
          io.trace({ action: act, result: "protected" });
          if (!dispatched && (f.studio || f.search) && stale++ < 1) {
            await observe(
              "That surface cannot accept this action. Use only a visible app search result, SelfMe navigation, global search or its visible draft field. Never retry a protected action.",
            );
            continue;
          }
          if (f.studio || f.search) return { ok: false, error: "noTarget" };
          // A generic native access error cannot establish that a person
          // must authenticate. AccessPrompt and protected hits are explicit.
          if (dispatched) return { ok: false, error: "uncertain" };
          if (!rejected(d, "permission"))
            return { ok: false, error: "noTarget" };
          await observe(
            "The OS did not allow this route. Do not retry it. Inspect the new view for an ordinary alternative or an actual private verification step.",
          );
          continue;
        }
        throw new VisualError(code);
      }
    }
    return { ok: false, error: "timeout" };
  }
}
