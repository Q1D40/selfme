import { z } from "zod";
import { isSelfMeApplication } from "./desktop-identity.ts";
export const awakenModel = "gpt-live-1.2";
export const awakenBackend = "gpt-6.1-terra";
export type AwakenFailure =
  | "invalid"
  | "access"
  | "quota"
  | "busy"
  | "network"
  | "storage"
  | "microphone"
  | "device"
  | "connection"
  | "closed"
  | "locked"
  | "timeout"
  | "protocol"
  | "expired"
  | "limit"
  | "window"
  | "cancelled"
  | "video"
  | "playback"
  | "focus"
  | "obscured"
  | "takeover"
  | "unavailable"
  | "ambiguous"
  | "noTarget"
  | "browserUnavailable"
  | "launcherAmbiguous"
  | "webAddress"
  | "webLaunch"
  | "webUnconfirmed"
  | "unverifiedDraft"
  | "stillWaiting"
  | "closePending"
  | "windowClosePending"
  | "uncertain"
  | "pointer";
const id = z.string().uuid();
export const awakenKey = z
  .string()
  .trim()
  .min(12)
  .max(1024)
  .regex(/^sk-[A-Za-z0-9_-]+$/);
export const awakenPhases = [
  "connecting",
  "listening",
  "thinking",
  "acting",
  "speaking",
  "confirm",
  "muted",
  "sharing",
  "paused",
] as const;
export type AwakenPhase = (typeof awakenPhases)[number];
const detail = z
  .object({
    text: z.string().max(6200).optional(),
    turn: z.number().int().optional(),
    action: z.enum(["stay", "draft", "resume"]).optional(),
    application: z.string().max(160).optional(),
    working: z.boolean().optional(),
    awaitingAnswer: z.boolean().optional(),
    listening: z.boolean().optional(),
    microphone: z
      .enum(["opening", "unavailable", "offline", "reconnecting"])
      .optional(),
  })
  .strict();
export type AwakenDetail = z.infer<typeof detail>;
export const awakenTrace = z
  .object({
    type: z.literal("trace"),
    id,
    action: z.enum([
      "voice",
      "text",
      "stop",
      "resume",
      "microphone",
      "share",
      "inspect",
      "move",
      "scroll",
      "click",
      "type",
      "key",
      "closeWindow",
      "handoff",
      "question",
      "answer",
      "draftInput",
      "targetRefresh",
      "tabAction",
      "returnWindow",
      "focusRecovery",
      "valueTransfer",
      "actionGroup",
      "keyboardPath",
      "fieldSequence",
      "delivery",
      "read",
      "draft",
      "delegation",
      "response",
      "connection",
      "screen",
      "decision",
      "plannerLink",
      "planSocket",
      "planAccepted",
      "planFirst",
      "planDecode",
      "planDelta",
      "planHttp",
      "voiceSettle",
      "voiceTail",
      "firstAction",
      "sequence",
      "observeReady",
      "localOpen",
      "launchWindow",
      "appName",
      "speechFragment",
      "speechPlan",
      "reconnect",
      "transport",
      "liveError",
      "localQuit",
      "dockMenu",
      "profileEntry",
      "editor",
      "plannerHandoff",
      "inputGuard",
      "proposal",
      "visitSite",
      "route",
      "queryChange",
      "recipient",
      "goalSequence",
      "reviewHandoff",
      "clarify",
      "reobserve",
      "locate",
      "capture",
      "rightClick",
      "doubleClick",
      "hold",
      "window",
      "studio",
      "search",
      "verify",
      "guide",
      "drag",
    ]),
    result: z.enum([
      "ask",
      "answer",
      "read",
      "draft",
      "started",
      "closed",
      "quota",
      "device",
      "access",
      "invalid",
      "limit",
      "playback",
      "confirmed",
      "alternative",
      "disconnected",
      "rejected",
      "remote_hangup",
      "connection_lost",
      "close_requested",
      "content",
      "done",
      "blocked",
      "cancelled",
      "unknown",
      "takeover",
      "obscured",
      "noTarget",
      "unavailable",
      "closePending",
      "windowClosePending",
      "stalled",
      "network",
      "protocol",
      "connection",
      "window",
      "expired",
      "video",
      "locked",
      "timeout",
      "pointer",
      "focus",
      "protected",
      "busy",
      "stale",
      "visual",
      "unlabelled",
      "searchResult",
      "surface",
      "field",
      "changed",
      "menu",
      "unknownTarget",
      "navigationSource",
      "navigationSlot",
      "multiline",
      "noProgress",
      "retained",
      "browserUnavailable",
      "launcherAmbiguous",
      "webAddress",
      "webLaunch",
      "webUnconfirmed",
      "observed",
      "permission",
      "search",
      "click",
      "type",
      "key",
      "composeChat",
      "focusAndType",
      "sendChat",
      "doubleClick",
      "rightClick",
      "navigate",
      "selectTab",
      "closeTabs",
      "returnWindow",
      "visitSite",
      "wait",
      "move",
      "accessibility",
      "inaccessible",
      "manualSend",
      "manualAccess",
      "manualQuit",
      "manualClose",
      "handoff",
      "missed",
      "unverifiedDraft",
      "ambiguous",
      "uncertain",
      "stillWaiting",
      "readUnavailable",
    ]),
    ms: z.number().int().nonnegative().max(3600000).optional(),
  })
  .strict();
export type AwakenTrace = z.infer<typeof awakenTrace>;
export const awakenPreferences = z
  .object({
    speed: z.enum(["deliberate", "balanced", "fast"]),
  })
  .strict();
export type AwakenPreferences = z.infer<typeof awakenPreferences>;
// Keep the pace from older local settings, stripping retired fields before IPC.
export const storedAwakenPreferences = z
  .object(awakenPreferences.shape)
  .catch({ speed: "balanced" });
export const awakenShortcutChoice = z.enum(["off", "space", "f8"]);
export type AwakenShortcutChoice = z.infer<typeof awakenShortcutChoice>;
// The same revision may be read ahead of the speech boundary. Only a
// matching visual command can use its result, and only after a fresh frame.
const speechBreaks = z.array(z.number().int().positive().max(4000)).max(64);
const speechRevision = z
  .object({
    turn: id,
    text: z.string().trim().min(1).max(4000),
    breaks: speechBreaks.optional(),
  })
  .strict();
export type AwakenSpeech = z.infer<typeof speechRevision>;
export const awakenCommand = z.discriminatedUnion("type", [
  z
    .object({ type: z.literal("shortcut"), choice: awakenShortcutChoice })
    .strict(),
  awakenTrace,
  z
    .object({
      type: z.literal("prepareVisual"),
      id,
      observe: z.boolean(),
      speech: speechRevision.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("visual"),
      id,
      turn: id,
      text: z.string().trim().min(1).max(4000),
      recheck: z.boolean().optional(),
      previewTurn: id.optional(),
      spoken: z.boolean().optional(),
      breaks: speechBreaks.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("cancelVisual"),
      id,
      turn: id,
      replacing: z.boolean().optional(),
    })
    .strict(),
  z.object({ type: z.literal("stopVisual"), id }).strict(),
  z.object({ type: z.literal("status") }).strict(),
  z.object({ type: z.literal("remove") }).strict(),
  z
    .object({ type: z.literal("microphone"), request: z.boolean().optional() })
    .strict(),
  z
    .object({
      type: z.literal("begin"),
      id,
      mode: z.enum(["probe", "desktop"]).optional(),
      preferences: awakenPreferences.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("connect"),
      id,
      locale: z.enum(["zh-CN", "en"]),
      key: awakenKey.optional(),
      sdp: z.string().min(80).max(131072),
    })
    .strict(),
  z
    .object({
      type: z.literal("reconnect"),
      id,
      sdp: z.string().min(80).max(131072),
    })
    .strict(),
  z.object({ type: z.literal("ready"), id }).strict(),
  z.object({ type: z.literal("stop"), id }).strict(),
  z
    .object({
      type: z.literal("phase"),
      id,
      phase: z.enum(awakenPhases),
      muted: z.boolean(),
      level: z.number().min(0).max(1).optional(),
      detail: detail.optional(),
      sharing: z.boolean().optional(),
    })
    .strict(),
  z.object({ type: z.literal("front"), id }).strict(),
]);
export type AwakenCommand = z.infer<typeof awakenCommand>;
export type AwakenReply =
  | {
      ok: true;
      runId?: string;
      applications?: string[];
      configured?: boolean;
      microphone?: boolean;
      application?: string;
      desktop?: boolean;
      visual?: boolean;
      outcome?: AwakenOutcome;
      sdp?: string;
      sessionId?: string;
      png?: string;
      observationId?: string;
      performed?: boolean;
      closed?: boolean;
      skipped?: boolean;
    }
  | { ok: false; error: AwakenFailure };
export type AwakenAim = {
  runId: string;
  sessionId: string;
  point: { x: number; y: number };
  from: { x: number; y: number };
  click: boolean;
};
export type AwakenOutcome =
  | { kind: "answer" | "ask" | "read" | "draft" | "insertDraft"; text: string }
  | {
      kind: "handoff";
      reason: "manualAccess" | "handoff";
    }
  | { kind: "done" };
export type AwakenSignal =
  | "shortcut"
  | {
      type: "activity";
      turn: string;
      acting: boolean;
      performed?: boolean;
      attempted?: boolean;
    }
  | { type: "type"; text: string }
  | "pause"
  | "resume"
  | "stay"
  | "insert"
  | "dismiss"
  | "toggleMute"
  | "stop"
  | "open"
  | "interrupt"
  | "locked"
  | "lost";
export interface AwakenHost {
  command(command: AwakenCommand): Promise<AwakenReply>;
  subscribe(
    listener: (event: { id: string; signal: AwakenSignal }) => void,
  ): () => void;
}

// Ordinary clicks must not grant consent. The desktop driver separately
// verifies explicit, one-use dialog choices. Private surfaces stay excluded.
export function privateWindow(application: string, title = "") {
  return (
    isSelfMeApplication(application) ||
    /password|keychain|bitwarden|keepass|1password|authenticator|system settings|system preferences|credential|密码|钥匙串|系统设置|身份验证|安全性与隐私|验证码|支付密码|private browsing|incognito|隐身|无痕/i.test(
      application + " " + title,
    ) ||
    /^(?:terminal|iterm2?|warp|powershell|cmd|windows terminal|cmd\.exe|终端|命令提示符|设置|settings|windows security|securityagent|loginwindow)$/i.test(
      application.trim(),
    )
  );
}
export function operatorOnly(
  action: {
    kind: string;
    ref?: string;
    key?: string;
    text?: string;
    point?: unknown;
  },
  element?: {
    name?: string;
    role?: string;
    protected?: boolean;
    editable?: boolean;
  },
) {
  if (action.kind === "move" || action.kind === "scroll") return false;
  if (action.kind === "key")
    return ![
      "Tab",
      "Escape",
      "ArrowUp",
      "ArrowDown",
      "ArrowLeft",
      "ArrowRight",
    ].includes(action.key ?? "");
  if (
    action.kind === "drag" ||
    !action.ref ||
    action.point ||
    !element ||
    element.protected
  )
    return true;
  const label = element.name?.trim() ?? "";
  if (
    /删除|移除|清空|格式化|付款|支付|发送|发布|提交|授权|确认|同意|允许|购买|安装|转账|转发|共享|登录|注销|重置|覆盖|丢弃|替换|上传|下单|密码|密钥|口令|验证码|执行|运行|退出|关机|重启|\b(?:confirm|delete|remove|erase|clear|discard|publish|pay|send|submit|allow|purchase|install|authorize|sign|login|transfer|reset|accept|share|replace|upload|run|password|secret|token|passcode|approve|checkout|execute|restart|shutdown|quit)\b/i.test(
      label,
    )
  )
    return true;
  if (action.kind === "type")
    return (
      !element.editable ||
      /[\r\n]|^\s*(?:javascript|file|data):/i.test(action.text ?? "") ||
      /shell|terminal|terminal input|终端|地址栏|address bar/i.test(label)
    );
  return !label && !element.editable;
}
