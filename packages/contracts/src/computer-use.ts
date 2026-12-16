import { z } from "zod";

export const COMPUTER_PAUSED_BY_LOCK = "锁屏时已暂停电脑操作。";
export const COMPUTER_REQUIRES_UNLOCK = "请先解锁电脑，再继续电脑操作。";

export const computerPermission = z.enum(["screen", "input"]);
export type ComputerPermission = z.infer<typeof computerPermission>;
export type ComputerPermissionState =
  "checking" | "granted" | "required" | "unavailable";
export type ComputerAccess = "observe" | "control";
export type ComputerSessionState =
  | "permission"
  | "launch"
  | "launching"
  | "stop"
  | "stopping"
  | "confirm"
  | "active"
  | "foreground"
  | "paused"
  | "handoff"
  | "resuming";

export interface ComputerWindowLabel {
  id: string;
  application: string;
  title: string;
}

export interface ComputerSessionView {
  id: string;
  runId: string;
  revision: number;
  application: string;
  window?: ComputerWindowLabel;
  windows: ComputerWindowLabel[];
  access: ComputerAccess;
  applicationAction?: "start" | "stop";
  state: ComputerSessionState;
  inputMode?: "window" | "foreground";
  reason?: string;
}

export interface ComputerPointer {
  x: number;
  y: number;
  mode: "move" | "hover" | "click";
  at: number;
}

export interface ComputerUseView {
  platform: "darwin" | "win32";
  screenLocked?: boolean;
  permissions: Record<ComputerPermission, ComputerPermissionState>;
  session: ComputerSessionView | null;
  pointer: ComputerPointer | null;
  error?: string;
}

export const computerSessionCommand = z
  .object({
    type: z.literal("computer.session.control"),
    runId: z.string().uuid(),
    sessionId: z.string().uuid(),
    revision: z.number().int().nonnegative(),
    action: z.enum([
      "allow",
      "launch",
      "stop",
      "foreground",
      "pause",
      "resume",
      "end",
    ]),
    windowId: z.string().min(1).max(128).optional(),
  })
  .strict();
export type ComputerSessionCommand = z.infer<typeof computerSessionCommand>;

export const computerUseCommands = [
  z.object({ type: z.literal("computer.permissions.refresh") }).strict(),
  z
    .object({
      type: z.literal("computer.permissions.open"),
      permission: computerPermission,
    })
    .strict(),
  computerSessionCommand,
] as const;

const point = z
  .object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) })
  .strict();
export const computerActionSchema = z
  .object({
    kind: z.enum(["click", "move", "drag", "scroll", "type", "key"]),
    ref: z.string().min(1).max(80).optional(),
    point: point.optional(),
    destination: point.optional(),
    text: z.string().min(1).max(4000).optional(),
    key: z.string().min(1).max(40).optional(),
    modifiers: z
      .array(z.enum(["shift", "control", "alt", "meta"]))
      .max(4)
      .optional(),
    deltaX: z.number().int().min(-1080).max(1080).optional(),
    deltaY: z.number().int().min(-1080).max(1080).optional(),
  })
  .strict();
export type ComputerAction = z.infer<typeof computerActionSchema>;

export const MAX_COMPUTER_REPEAT_MS = 60_000;
const computerRepeatSchema = z
  .object({
    refs: z
      .array(z.string().min(1).max(80))
      .min(1)
      .max(20)
      .describe("Click these observed controls in order, cycling as needed."),
    count: z.number().int().min(2).max(20),
    intervalMs: z.number().int().min(250).max(10_000),
  })
  .strict()
  .refine(
    ({ refs, count, intervalMs }) =>
      refs.length <= count && count * intervalMs <= MAX_COMPUTER_REPEAT_MS,
    "点击次数需覆盖指定控件，连续点击最长一分钟。",
  );

export const computerUseCallSchema = z
  .object({
    operation: z.enum([
      "find",
      "startApplication",
      "applicationStatus",
      "stopApplication",
      "open",
      "observe",
      "act",
      "repeat",
      "closeWindow",
      "handoff",
      "close",
    ]),
    application: z.string().trim().min(1).max(4096).optional(),
    applicationRunId: z.string().uuid().optional(),
    window: z.string().trim().min(1).max(200).optional(),
    access: z.enum(["observe", "control"]).optional(),
    launch: z.boolean().optional(),
    sessionId: z.string().uuid().optional(),
    observationId: z.string().uuid().optional(),
    screenshot: z.boolean().optional(),
    action: computerActionSchema.optional(),
    repeat: computerRepeatSchema.optional(),
    reason: z.string().trim().min(1).max(240).optional(),
  })
  .strict()
  .superRefine((call, ctx) => {
    if (
      ["applicationStatus", "stopApplication"].includes(call.operation) &&
      !call.applicationRunId
    )
      ctx.addIssue({
        code: "custom",
        path: ["applicationRunId"],
        message: "请提供已知的应用运行记录。",
      });
    if (
      call.applicationRunId &&
      !["open", "applicationStatus", "stopApplication"].includes(call.operation)
    )
      ctx.addIssue({
        code: "custom",
        path: ["applicationRunId"],
        message: "这项操作不使用应用运行记录。",
      });
    if (
      call.operation === "open" &&
      call.applicationRunId &&
      (call.application || call.launch)
    )
      ctx.addIssue({
        code: "custom",
        path: ["applicationRunId"],
        message: "接续已启动的应用时，只传应用运行记录和所需窗口范围。",
      });
    if (
      call.operation === "repeat" &&
      (!call.repeat || !call.observationId || call.action)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["repeat"],
        message: "连续点击需要当前观察与控件列表。",
      });
    } else if (call.operation !== "repeat" && call.repeat) {
      ctx.addIssue({
        code: "custom",
        path: ["repeat"],
        message: "仅连续点击可以指定重复参数。",
      });
    }
  });
export type ComputerUseCall = z.infer<typeof computerUseCallSchema>;

export function isComputerWindowOperation(operation: string) {
  return [
    "open",
    "observe",
    "act",
    "repeat",
    "closeWindow",
    "handoff",
    "close",
  ].includes(operation);
}

export const COMPUTER_USE_TOOLS = [
  {
    type: "function",
    name: "selfme_computer",
    description:
      "Use for a user-requested desktop application task if suitable native Computer Use is unavailable or the user requests SelfMe. A native denial, unanswered prompt or handoff is not unavailability. find checks installed apps by name, common short name, system ID or full application path. Exact matches take priority. If several apps match, ask the user which one they mean before starting or controlling an app. Results include available location, version and running information. For SelfMe-managed app work, startApplication opens or reuses just the app with confirmation for a new launch and returns an applicationRunId plus distinct process and window readiness. applicationStatus checks that record, and find can recover it in the same conversation. stopApplication requests a normal exit of an instance started and tracked by SelfMe after the user asks to exit it. Check whether it actually stopped. open binds one window for observe or control; pass applicationRunId to hand off a previously opened app after its window is ready, or use application and launch:true if the user asked to open and operate in one step. A reused app stays open when the window session is released. observe returns scoped controls and an optional screenshot. Prefer control refs and consume each observationId once per act or repeat. For timed clicks use operation:repeat with repeat:{refs,count,intervalMs}. Use pressable control refs from the same observation, in click order (cycling if count exceeds the list), up to 20 clicks and one minute; e.g. 20 clicks at 3000 ms. The tool schedules and tracks each click. Do not substitute Shell, separate model turns, or coordinate input for this timing. Check repeat.completed before acting again after a stop or error. Normalized coordinates and global keys may require separate foreground consent. Observe after acting, including after repeat; accepted clicks alone do not prove the requested outcome. closeWindow closes only the selected window after a fresh observation. For a verified result, call close with the observationId from the latest observe of the requested outcome. If close returns closed:false, follow its observation guidance and retry close while the session is still open. To release the window with an unverified result, omit observationId and give a reason. Use handoff for protected input or external side effects requiring the user. Do not use shell, scripts or other tools to bypass app scope, a denial, a paused session or a pending approval. Report separately what happened and what still needs verification.",
    inputSchema: z.toJSONSchema(computerUseCallSchema, { target: "draft-7" }),
  },
];
