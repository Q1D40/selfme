import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  COMPUTER_PAUSED_BY_LOCK,
  isSelfMeApplication,
  SELFME_PROTECTED_TARGET,
  COMPUTER_REQUIRES_UNLOCK,
  computerUseCallSchema,
  computerInputError,
  MAX_COMPUTER_REPEAT_MS,
  type ComputerAccess,
  type ComputerAction,
  type ComputerPermission,
  type ComputerPointer,
  type ComputerSessionCommand,
  type ComputerSessionView,
  type ComputerUseCall,
  type ComputerUseView,
} from "../../contracts/src/computer-use.ts";
import {
  ComputerDriverError,
  type ComputerDriver,
  type NativeComputerApp,
  type NativeComputerElement,
  type NativeComputerObservation,
  type NativeComputerResult,
  type NativeComputerWindow,
} from "./computer-driver.ts";
import { ApplicationService, type ApplicationRun } from "./applications.ts";
import { InteractiveDisplay } from "./interactive-display.ts";

export interface ComputerOwner {
  runId: string;
  alive(): boolean;
  allowControl: boolean;
  canOpenBrowserWindow?(application: string): boolean;
  scopeKey?: string;
  applicationScope?: string;
  interrupt?(reason: string, reuseWindow: boolean): Promise<void>;
  repeatProgress?(progress: ComputerRepeatProgress): void;
}
type ComputerRepeat = NonNullable<ComputerUseCall["repeat"]>;
export interface ComputerRepeatProgress {
  count: number;
  intervalMs: number;
  completed: number;
  actions: { startedAtMs: number; completedAtMs: number }[];
  lastClickUncertain?: true;
}

class ComputerRepeatError extends ComputerDriverError {
  constructor(
    code: string,
    message: string,
    readonly progress: ComputerRepeatProgress,
  ) {
    super(code, message);
  }

  override result() {
    return { ...super.result(), observeAgain: true, repeat: this.progress };
  }
}
interface ComputerResult {
  value: Record<string, unknown>;
  image?: { type: "inputImage"; imageUrl: string };
}
interface Observation {
  id: string;
  at: number;
  window: NativeComputerWindow;
  elements: Map<string, NativeComputerElement>;
}
interface HoverProgress {
  durationMs: number;
  elapsedMs: number;
  completed: boolean;
  restarts?: number;
}
class HoverStopped extends ComputerDriverError {
  constructor(
    message: string,
    readonly hover: HoverProgress,
  ) {
    super("work_stopped", message);
  }

  override result() {
    return {
      ...super.result(),
      performed: false,
      observeAgain: true,
      hover: this.hover,
    };
  }
}

interface Session {
  releaseDisplay: () => void;
  view: ComputerSessionView;
  owner: ComputerOwner;
  applicationQuery: string;
  title?: string;
  canLaunch: boolean;
  app?: NativeComputerApp;
  applicationRun?: ApplicationRun;
  choices: NativeComputerWindow[];
  window?: NativeComputerWindow;
  observation?: Observation;
  busy: boolean;
  focusMisses?: number;
  windowMisses?: number;
  repeating?: AbortController;
  repeatInputStamp?: string;
  repeated?: true;
  hovering?: AbortController;
  hover?: HoverProgress;
  checkingFocus?: boolean;
  admission: Promise<ComputerResult>;
  accept(value: ComputerResult): void;
  reject(error: Error): void;
  waiting: Set<() => void>;
}
interface PausedWindow {
  sessionId: string;
  applicationRun?: ApplicationRun;
  hover?: HoverProgress;
  scopeKey: string;
  query: string;
  title?: string;
  access: ComputerAccess;
  inputMode?: ComputerSessionView["inputMode"];
  app?: NativeComputerApp;
  window: NativeComputerWindow;
  armed: boolean;
  adjustment?: true;
}

export class ComputerUseService {
  private displayOwner?: string;
  private releaseExternal?: () => void;
  // The desktop shell holds this lease while another surface owns input.
  // This interface accepts no screenshots, window ids, actions or callbacks.
  reserveDisplay(id: string) {
    if (this.locked || this.closed)
      return { ok: false, error: "locked" } as const;
    if (
      this.session ||
      this.asking ||
      this.nativeActions.size ||
      this.displayOwner ||
      this.display.busy ||
      this.driver.relinquishDisplay?.() === false
    )
      return { ok: false, error: "busy" } as const;
    const release = this.display.acquire("external:" + id);
    if (!release) return { ok: false, error: "busy" } as const;
    this.displayOwner = id;
    this.releaseExternal = release;
    return { ok: true } as const;
  }
  releaseDisplay(id: string) {
    if (this.displayOwner === id) {
      this.displayOwner = undefined;
      this.releaseExternal?.();
      this.releaseExternal = undefined;
    }
    return { ok: true } as const;
  }
  private permissions: ComputerUseView["permissions"] = {
    screen: "checking",
    input: "checking",
  };
  // Suppress repeated automatic prompts while macOS is processing a decision.
  // This does not affect what a user-initiated request does.
  private readonly prompted = new Set<ComputerPermission>();
  private asking?: ComputerPermission;
  private systemPrompt = false;
  private refreshAfterPrompt = false;
  private error?: string;
  private session?: Session;
  private pointer: ComputerPointer | null = null;
  private pointerTarget?: ComputerPointer;
  private nativeActions = new Map<string, Promise<void>>();
  private pausedWindows = new Map<string, PausedWindow>();
  private checking?: Promise<void>;
  private recheck?: NodeJS.Timeout;
  private closed = false;
  private timer?: NodeJS.Timeout;
  private locked = false;
  private lockRevision = 0;
  private readonly applications: ApplicationService;

  constructor(
    private readonly driver: ComputerDriver,
    private readonly publish: () => void,
    private readonly display = new InteractiveDisplay(),
  ) {
    this.applications = new ApplicationService(driver);
  }

  view(): ComputerUseView {
    return {
      platform: this.driver.platform,
      screenLocked: this.locked,
      permissions: { ...this.permissions },
      askingPermission: this.asking,
      session: this.session ? structuredClone(this.session.view) : null,
      pointer: this.pointer && { ...this.pointer },
      error: this.error,
    };
  }

  get screenLocked() {
    return this.locked;
  }

  async setScreenLocked(locked: boolean) {
    if (locked === this.locked) return;
    this.locked = locked;
    clearTimeout(this.recheck);
    this.lockRevision++;
    if (!locked) {
      this.publish();
      void this.refresh();
      return;
    }
    const session = this.session;
    if (
      session &&
      this.current(session) &&
      !["paused", "handoff"].includes(session.view.state)
    ) {
      await this.interrupt(session, "paused", COMPUTER_PAUSED_BY_LOCK);
    } else this.publish();
  }

  refresh(attempt = 0): Promise<void> {
    if (this.closed || this.locked) return Promise.resolve();
    if (this.systemPrompt) {
      // The native helper processes requests serially. Do not queue a short
      // preflight timeout behind a system dialog that is awaiting a person.
      this.refreshAfterPrompt = true;
      return Promise.resolve();
    }
    if (this.checking) return this.checking;
    clearTimeout(this.recheck);
    const revision = this.lockRevision;
    this.checking = (async () => {
      try {
        const value = await this.driver.call<{
          screen: boolean;
          input: boolean;
        }>({ operation: "permissions" });
        if (revision !== this.lockRevision) return;
        const missing =
          this.driver.platform === "darwin" ? "required" : "unavailable";
        this.permissions = {
          screen: value.screen ? "granted" : missing,
          input: value.input ? "granted" : missing,
        };
        for (const permission of this.prompted)
          if (value[permission]) this.prompted.delete(permission);
        this.error = undefined;
        const session = this.session;
        if (session?.view.state === "permission")
          await this.resolveWindows(session);
        else if (
          session &&
          session.view.state === "active" &&
          !this.hasPermission(session.view.access)
        )
          await this.interrupt(
            session,
            "handoff",
            "系统权限已变化。授权后可以继续操作。",
          );
      } catch (error) {
        if (revision !== this.lockRevision) return;
        this.permissions = { screen: "unavailable", input: "unavailable" };
        this.error =
          error instanceof Error ? error.message : "电脑操作暂不可用。";
        if (this.session) this.end(this.session, this.error);
      } finally {
        this.checking = undefined;
        this.publish();
        if (!this.locked && revision !== this.lockRevision) void this.refresh();
        else this.schedulePermissionCheck(attempt);
      }
    })();
    return this.checking;
  }

  // Settings may regain focus before macOS has propagated a new decision.
  // Only recheck an outstanding user grant. Never reset or re-prompt on a timer.
  private schedulePermissionCheck(attempt: number) {
    const wait = [500, 1200, 2500][attempt];
    if (
      wait === undefined ||
      this.closed ||
      this.locked ||
      this.asking ||
      this.driver.platform !== "darwin" ||
      this.error ||
      this.prompted.size === 0
    )
      return;
    clearTimeout(this.recheck);
    this.recheck = setTimeout(() => void this.refresh(attempt + 1), wait);
    this.recheck.unref();
  }

  private requestMissingPermission(session: Session) {
    const permission =
      this.permissions.screen !== "granted" ? "screen" : "input";
    if (
      this.permissions[permission] !== "required" ||
      this.asking ||
      this.prompted.has(permission)
    )
      return;

    void this.ask(permission, session).catch((error) => {
      if (!this.current(session)) return;
      this.error =
        error instanceof Error ? error.message : "电脑操作暂不可用。";
      this.publish();
    });
  }

  // Only the explicit Enable action in Settings or a task card may reset
  // access. A tool call, a timer and regaining focus never take this path.
  async requestPermission(permission: ComputerPermission) {
    this.requireUnlocked();
    if (this.driver.platform !== "darwin")
      throw Error("当前系统无法打开这项权限设置。");
    if (
      this.closed ||
      this.asking ||
      this.permissions[permission] === "granted"
    )
      return;
    await this.ask(permission);
  }

  private async ask(permission: ComputerPermission, session?: Session) {
    const release = this.display.acquire(
      "desktop:" + (this.session?.view.id ?? randomUUID()),
    );
    if (!release)
      throw new ComputerDriverError("busy", "桌面正在使用中。请稍后再试。");
    const revision = this.lockRevision;
    const checking = this.checking;
    clearTimeout(this.recheck);
    this.asking = permission;
    this.publish();
    let granted = false;
    let resetFailed = false;
    try {
      if (!session) {
        await checking;
        if (this.closed || this.locked || revision !== this.lockRevision)
          return;
        await this.refresh();
        if (
          this.closed ||
          this.locked ||
          revision !== this.lockRevision ||
          this.permissions[permission] !== "required"
        )
          return;
        this.systemPrompt = true;
        // No previous record is required. Still ask the OS if it couldn't
        // remove an entry, e.g. on a first launch.
        resetFailed = !(await this.driver.call<boolean>({
          operation: "resetPermission",
          permission,
        }));
      }
      if (this.closed || this.locked || revision !== this.lockRevision) return;
      this.prompted.add(permission);
      this.systemPrompt = true;
      granted = await this.driver.call<boolean>({
        operation: "requestPermission",
        permission,
      });
      // Accessibility can return before its native sheet is visible. Keep
      // the same click in flight through a double-click and recheck once.
      if (!session && !granted) await delay(600);
    } finally {
      this.systemPrompt = false;
      this.asking = undefined;
      release();
      this.publish();
    }
    const refresh = !session || granted || this.refreshAfterPrompt;
    this.refreshAfterPrompt = false;
    if (refresh) {
      await checking;
      if (!session || this.current(session)) await this.refresh();
    } else this.schedulePermissionCheck(0);
    if (
      resetFailed &&
      !granted &&
      !this.closed &&
      revision === this.lockRevision &&
      this.permissions[permission] === "required"
    ) {
      throw Error(
        permission === "screen"
          ? "请在系统设置的「屏幕与系统录音」中开启 SelfMe。"
          : "请在系统设置的「辅助功能」中开启 SelfMe。",
      );
    }
  }

  private hasPermission(access: ComputerAccess) {
    return (
      this.permissions.screen === "granted" &&
      (access === "observe" || this.permissions.input === "granted")
    );
  }

  private current(session: Session) {
    return this.session === session && session.owner.alive();
  }

  private windowsFor(session: Session) {
    this.requireUnlocked();
    return this.driver.call<NativeComputerWindow[]>({
      operation: "list",
      application: session.view.application,
      applicationId: session.app?.id,
      path: session.app?.path,
      process: session.applicationRun?.process,
      title: session.title,
    });
  }

  private async loadWindows(session: Session) {
    const windows = await this.windowsFor(session);
    if (!this.current(session) || session.view.state !== "permission") return;
    const grant = this.pausedWindows.get(session.owner.runId);
    this.pausedWindows.delete(session.owner.runId);
    if (
      grant?.armed &&
      grant.scopeKey === session.owner.scopeKey &&
      grant.access === session.view.access &&
      (grant.adjustment ||
        (grant.query === session.applicationQuery &&
          grant.title === session.title))
    ) {
      const old = grant.window;
      const match = windows.find(
        (window) =>
          old.instance &&
          window.id === old.id &&
          window.pid === old.pid &&
          window.instance === old.instance,
      );
      if (match) {
        session.view.inputMode = grant.inputMode;
        session.hover = grant.hover;
        await this.bind(session, match);
        return;
      }
    }
    if (!windows.length) {
      if (!session.app || session.canLaunch) {
        const matches = await this.applications.find(session.applicationQuery);
        if (!this.current(session) || session.view.state !== "permission")
          return;
        if (matches.length > 1)
          throw Error("有多个匹配的应用，请用应用标识或完整路径再试。");
        if (matches.length === 1) {
          session.app = matches[0];
          session.view.application = matches[0].name;
          const resolvedWindows = await this.windowsFor(session);
          if (!this.current(session) || session.view.state !== "permission")
            return;
          if (resolvedWindows.length) {
            this.offerWindows(session, resolvedWindows);
            return;
          }
        }
      }
      if (session.canLaunch && session.app) {
        this.transition(session, "launch");
        return;
      }
      if (session.view.browserAlternative) {
        this.offerWindows(session, []);
        return;
      }
      this.end(
        session,
        new ComputerDriverError(
          "window_unavailable",
          `找不到「${session.view.application}」的可用窗口。打开该窗口后可以重试。`,
        ),
      );
      return;
    }
    this.offerWindows(session, windows);
  }

  private offerWindows(session: Session, windows: NativeComputerWindow[]) {
    session.choices = windows;
    session.view.windows = windows.map(({ id, application, title }) => ({
      id,
      application,
      title,
    }));
    this.transition(session, "confirm");
  }

  private async resolveWindows(session: Session) {
    if (
      this.locked ||
      !this.current(session) ||
      session.view.state !== "permission"
    )
      return;
    if (!this.hasPermission(session.view.access)) {
      if (session.view.browserAlternative) return;
      if (this.driver.platform === "win32")
        this.end(
          session,
          "当前 Windows 桌面无法提供所需的窗口捕获或输入能力。",
        );
      else this.requestMissingPermission(session);
      return;
    }
    try {
      await this.loadWindows(session);
    } catch (error) {
      if (this.current(session))
        this.end(
          session,
          error instanceof Error ? error.message : "无法找到目标窗口。",
        );
    }
  }

  async call(owner: ComputerOwner, raw: unknown): Promise<ComputerResult> {
    this.reconcile();
    if (this.closed || !owner.alive()) throw Error("这次工作已结束。");
    const parsed = computerUseCallSchema.safeParse(raw);
    if (!parsed.success)
      throw new ComputerDriverError(
        "invalid_arguments",
        computerInputError(parsed.error),
      );
    const call = parsed.data;
    if (
      (this.displayOwner || (!this.session && this.display.busy)) &&
      call.operation !== "find" &&
      call.operation !== "applicationStatus"
    )
      throw new ComputerDriverError("busy", "桌面正在使用中。请稍后再试。");
    if (isSelfMeApplication(call.application))
      throw new ComputerDriverError(
        "protected_target",
        SELFME_PROTECTED_TARGET,
      );
    if (call.operation === "find") {
      if (!call.application) throw Error("请提供要查找的应用。");
      const apps = await this.applications.find(call.application);
      if (!owner.alive()) throw Error("这次工作已结束。");
      return {
        value: {
          installed: apps.length > 0,
          apps: apps.map((app) => this.applications.describe(app)),
          applicationRuns: this.applications.recentRuns(
            this.applicationScope(owner),
            apps,
          ),
        },
      };
    }
    if (call.operation === "applicationStatus") {
      const record = this.applications.findRun(
        this.applicationScope(owner),
        call.applicationRunId!,
      );
      const value = await this.applications.status(record);
      if (!owner.alive()) throw Error("这次工作已结束。");
      return { value };
    }
    if (this.locked) {
      if (
        ["open", "startApplication", "stopApplication"].includes(call.operation)
      )
        await owner.interrupt?.(COMPUTER_PAUSED_BY_LOCK, true);
      throw new ComputerDriverError("screen_locked", COMPUTER_REQUIRES_UNLOCK);
    }
    if (
      call.operation === "startApplication" ||
      call.operation === "stopApplication"
    )
      return this.prepareApplicationAction(owner, call);
    if (call.operation === "open") return this.open(owner, call);
    const grant = this.pausedWindows.get(owner.runId);
    if (
      !this.session &&
      grant?.armed &&
      !grant.adjustment &&
      grant.sessionId === call.sessionId &&
      grant.scopeKey === owner.scopeKey &&
      (!call.access || call.access === grant.access) &&
      (!call.application ||
        [grant.query, grant.window.application, grant.app?.name].includes(
          call.application,
        )) &&
      (!call.window ||
        [grant.title, grant.window.title].includes(call.window)) &&
      (grant.access === "observe" || owner.allowControl)
    ) {
      // Reattach only to observe. Old coordinates, refs and observations
      // cannot authorize input even when the same window is still present.
      if (call.operation === "observe") {
        const admission = await this.open(owner, {
          operation: "open",
          access: grant.access,
          window: grant.title,
          ...(grant.applicationRun
            ? { applicationRunId: grant.applicationRun.id }
            : { application: grant.query }),
        });
        const result = await this.call(owner, {
          operation: "observe",
          sessionId: admission.value.sessionId,
          screenshot: call.screenshot,
        });
        return { ...result, value: { ...result.value, resumed: true } };
      }
      if (["act", "repeat", "closeWindow"].includes(call.operation))
        return {
          value: {
            performed: false,
            observeAgain: true,
            sessionId: grant.sessionId,
            reason:
              "任务已恢复。请用原会话标识重新观察窗口，再根据新结果决定下一步。",
          },
        };
    }
    const session = this.session;
    if (
      !session ||
      !this.current(session) ||
      owner.runId !== session.owner.runId ||
      owner.scopeKey !== session.owner.scopeKey ||
      call.sessionId !== session.view.id
    )
      throw Error("这次电脑操作已结束或不属于当前工作。");
    if (
      (call.application &&
        call.application !== session.applicationQuery &&
        call.application !== session.view.application) ||
      (call.window &&
        call.window !== session.title &&
        call.window !== session.view.window?.title)
    )
      throw new ComputerDriverError(
        "target_mismatch",
        "指定的应用或窗口与当前授权不一致。请停止操作，等待用户确认目标。",
      );
    if (
      !owner.allowControl &&
      ["act", "repeat", "closeWindow"].includes(call.operation)
    )
      throw Error("这个窗口只允许观察。");
    if (call.operation === "close") {
      if (session.busy) throw Error("正在处理这个窗口，请等待当前操作返回。");
      const observation = session.observation;
      const fresh =
        observation &&
        session.view.state === "active" &&
        Date.now() - observation.at <= 60000
          ? observation
          : undefined;
      const verified = !!fresh && fresh.id === call.observationId;
      if (
        !verified &&
        (call.observationId || (session.repeated && fresh && !call.reason))
      ) {
        return {
          value: {
            closed: false,
            performed: false,
            verified: false,
            observeAgain: !fresh,
            observationId: fresh?.id,
            reason: fresh
              ? "请用最新观察的 observationId 结束并记录结果。"
              : "窗口需要重新观察。",
          },
        };
      }
      this.end(session, "电脑操作已结束。");
      return { value: { closed: true, verified } };
    }
    if (call.operation === "handoff") {
      await this.interrupt(
        session,
        "handoff",
        call.reason ?? "等你完成窗口操作后继续。",
      );
      await this.untilActive(session);
      return { value: { resumed: true, observeAgain: true } };
    }
    if (session.view.state !== "active") {
      await this.untilActive(session);
      if (["act", "repeat", "closeWindow"].includes(call.operation))
        return {
          value: {
            performed: false,
            observeAgain: true,
            reason: "窗口需要重新观察。",
          },
        };
    }
    if (!session.window || session.busy)
      throw Error("正在处理这个窗口，请等待当前操作返回。");
    const revision = session.view.revision;
    session.busy = true;
    session.view.activity = {
      phase:
        call.operation === "observe"
          ? "observe"
          : call.operation === "repeat"
            ? "repeat"
            : "act",
      since: Date.now(),
    };
    this.publish();
    try {
      if (call.operation === "observe")
        return await this.observe(session, revision, call.screenshot !== false);
      if (call.operation === "closeWindow")
        return await this.closeWindow(session, revision, call.observationId);
      if (call.operation === "repeat" && call.repeat)
        return await this.repeatClicks(
          session,
          revision,
          call.observationId,
          call.repeat,
          owner.repeatProgress,
        );
      const result = await this.act(session, revision, call);
      if (
        result.value.performed &&
        ["type", "key"].includes(call.action?.kind ?? "")
      )
        session.focusMisses = 0;
      return result;
    } catch (error) {
      if (
        this.current(session) &&
        session.view.state === "active" &&
        error instanceof ComputerDriverError
      ) {
        if (
          error.code === "window_changed" ||
          error.code === "window_unstable"
        ) {
          session.observation = undefined;
          this.clearPointer();
          session.windowMisses = (session.windowMisses ?? 0) + 1;
          if (session.windowMisses >= 2 || error.code === "window_unstable") {
            session.windowMisses = 0;
            await this.interrupt(
              session,
              "paused",
              "暂时无法确认所选窗口。请将它显示在桌面上，等窗口稳定后继续。",
            );
          }
        } else if (error.code === "foreground_required") {
          this.clearPointer();
          session.observation = undefined;
          this.transition(session, "foreground", error.message);
        } else if (error.code === "input_focus") {
          session.focusMisses = (session.focusMisses ?? 0) + 1;
          if (session.focusMisses >= 2) {
            session.focusMisses = 0;
            await this.interrupt(
              session,
              "handoff",
              "未能确认输入位置。请在目标窗口中选中输入框，再继续。",
            );
          }
        } else if (
          ["focus_changed", "protected", "permission"].includes(error.code)
        ) {
          await this.interrupt(session, "handoff", error.message);
        }
      }
      if (
        call.operation !== "repeat" &&
        !(error instanceof HoverStopped) &&
        this.current(session) &&
        ["foreground", "paused", "handoff"].includes(session.view.state)
      ) {
        await this.untilActive(session);
        return {
          value: {
            performed: false,
            observeAgain: true,
            reason: "窗口需要重新观察。",
          },
        };
      }
      throw error;
    } finally {
      session.busy = false;
      if (this.current(session) && session.view.state === "active") {
        session.view.activity = { phase: "waiting", since: Date.now() };
        this.publish();
      }
    }
  }

  private applicationScope(owner: ComputerOwner) {
    return owner.applicationScope ?? owner.runId;
  }

  private async prepareApplicationAction(
    owner: ComputerOwner,
    call: ComputerUseCall,
  ) {
    if (!owner.allowControl) throw Error("当前工作只允许查看应用状态。");
    const action = call.operation === "startApplication" ? "start" : "stop";
    const scope = this.applicationScope(owner);
    const record = call.applicationRunId
      ? this.applications.findRun(scope, call.applicationRunId)
      : undefined;
    if (action === "stop" && record) this.applications.assertCanStop(record);
    const query = call.application ?? record?.app.name;
    if (!query) throw Error("请提供要打开的应用。");
    if (this.session) {
      const session = this.session;
      if (
        session.owner.runId === owner.runId &&
        session.owner.scopeKey === owner.scopeKey &&
        session.view.applicationAction === action &&
        session.applicationQuery === query &&
        session.applicationRun?.id === record?.id
      )
        return session.admission;
      throw Error("已有一个窗口操作会话。请先结束该会话。");
    }
    const options = record ? [record.app] : await this.applications.find(query);
    if (!owner.alive()) throw Error("这次工作已结束。");
    if (!options.length) throw Error("未找到这款应用，请核对名称或路径。");
    if (options.length > 1)
      throw Error("有多个匹配的应用，请用应用标识或完整路径再试。");
    const app = options[0];
    if (action === "start") {
      const reused = await this.applications.reuse(scope, app);
      if (!owner.alive()) throw Error("这次工作已结束。");
      if (reused) return { value: reused };
    } else if (record) {
      const status = await this.applications.status(record);
      if (!owner.alive()) throw Error("这次工作已结束。");
      if (!status.running)
        return { value: { ...status, requested: false, stopped: true } };
    }
    this.requireUnlocked();
    if (this.session) throw Error("已有一个窗口操作会话。请先结束该会话。");
    const session = this.beginSession(owner, query, "control", {
      app,
      applicationRun: record,
      applicationAction: action,
    });
    return session.admission;
  }

  private open(owner: ComputerOwner, call: ComputerUseCall) {
    if (!owner.alive()) throw Error("这次工作已结束。");
    const record = call.applicationRunId
      ? this.applications.findRun(
          this.applicationScope(owner),
          call.applicationRunId,
        )
      : undefined;
    const query = record?.app.name ?? call.application;
    if (!query || !call.access) throw Error("请提供目标应用及需要的操作范围。");
    if (call.access === "control" && !owner.allowControl)
      throw Error("当前工作只允许观察窗口。");
    const canLaunch = call.launch === true && call.access === "control";
    if (this.session) {
      const session = this.session;
      if (
        session.owner.runId === owner.runId &&
        session.owner.scopeKey === owner.scopeKey &&
        !session.view.applicationAction &&
        session.applicationQuery === query &&
        (!call.applicationRunId ||
          session.applicationRun?.id === call.applicationRunId) &&
        session.view.access === call.access &&
        session.title === call.window &&
        (!!session.window || session.canLaunch === canLaunch)
      )
        return session.admission;
      throw Error("已有一个窗口操作会话。请先结束该会话。");
    }
    const grant = this.pausedWindows.get(owner.runId);
    const retainedApp =
      grant?.armed && grant.scopeKey === owner.scopeKey && grant.query === query
        ? grant.app
        : undefined;
    const session = this.beginSession(owner, query, call.access, {
      app: record?.app ?? retainedApp,
      applicationRun: record,
      title: call.window,
      canLaunch,
      browserAlternative:
        call.access === "control" &&
        !call.window &&
        !record &&
        !grant?.armed &&
        owner.canOpenBrowserWindow?.(query) === true,
    });
    this.timer = setInterval(() => void this.checkFocus(), 180);
    this.timer.unref();
    void this.refresh().then(() => this.resolveWindows(session));
    return session.admission;
  }

  private beginSession(
    owner: ComputerOwner,
    query: string,
    access: ComputerAccess,
    options: {
      app?: NativeComputerApp;
      applicationRun?: ApplicationRun;
      applicationAction?: ComputerSessionView["applicationAction"];
      title?: string;
      canLaunch?: boolean;
      browserAlternative?: boolean;
    },
  ) {
    // Lookup and process checks above can yield. Recheck ownership at the
    // actual admission point, including native input still draining after stop.
    if (this.closed || !owner.alive()) throw Error("这次工作已结束。");
    this.requireUnlocked();
    const id = randomUUID();
    const releaseDisplay = this.display.acquire("desktop:" + id);
    if (!releaseDisplay)
      throw new ComputerDriverError("busy", "桌面正在使用中。请稍后再试。");
    let accept!: Session["accept"], reject!: Session["reject"];
    const admission = new Promise<ComputerResult>((resolve, fail) => {
      accept = resolve;
      reject = fail;
    });
    const session: Session = {
      releaseDisplay,
      view: {
        id,
        revision: 0,
        runId: owner.runId,
        application: options.app?.name ?? query,
        windows: [],
        access,
        applicationAction: options.applicationAction,
        ...(options.browserAlternative ? { browserAlternative: true } : {}),
        state:
          options.applicationAction === "start"
            ? "launch"
            : options.applicationAction === "stop"
              ? "stop"
              : "permission",
        inputMode: this.driver.platform === "darwin" ? "window" : "foreground",
      },
      owner,
      applicationQuery: query,
      title: options.title,
      canLaunch: options.canLaunch === true,
      app: options.app,
      applicationRun: options.applicationRun,
      choices: [],
      busy: false,
      accept,
      reject,
      admission,
      waiting: new Set(),
    };
    this.session = session;
    this.publish();
    return session;
  }

  async control(command: ComputerSessionCommand) {
    if (command.action !== "end" && command.action !== "pause")
      this.requireUnlocked();
    const session = this.session;
    if (
      !session ||
      !this.current(session) ||
      session.view.id !== command.sessionId ||
      session.owner.runId !== command.runId ||
      session.view.revision !== command.revision
    )
      throw Error("电脑操作状态已经变化，请查看当前状态。");
    switch (command.action) {
      case "browser": {
        if (
          !session.view.browserAlternative ||
          session.window ||
          !["permission", "confirm", "launch"].includes(session.view.state) ||
          !session.owner.canOpenBrowserWindow?.(session.applicationQuery)
        )
          throw Error("独立窗口暂不可用，请重新确认浏览器。");
        session.accept({
          value: {
            windowTool: "selfme_browser",
            display: "window",
            desktopAccess: false,
            guidance:
              "The user selected an independent visible browser with its own page pointer. No desktop window was authorized. Call selfme_browser open with display=window and the requested URL now. No further window choice or desktop tool. Verify the page action before reporting success.",
          },
        });
        this.end(session, "已选择独立窗口。");
        return;
      }
      case "desktop":
        if (
          !session.view.browserAlternative ||
          session.view.state !== "permission"
        )
          throw Error("电脑操作状态已经变化，请查看当前状态。");
        delete session.view.browserAlternative;
        this.transition(session, "permission");
        await this.resolveWindows(session);
        return;
      case "end":
        if (session.owner.interrupt) {
          await this.interrupt(
            session,
            "paused",
            "你已结束这次电脑操作。",
            false,
          );
          return;
        }
        this.end(session, "你已结束这次电脑操作。");
        return;
      case "pause":
        if (session.view.state !== "active")
          throw Error("当前窗口未在操作中。");
        await this.interrupt(session, "paused", "你可以先在目标窗口里操作。");
        return;
      case "foreground":
        if (session.view.state !== "foreground" || !session.window)
          throw Error("当前没有等待确认的前台操作。");
        session.view.inputMode = "foreground";
        await this.resume(session);
        return;
      case "launch":
        if (
          session.view.state !== "launch" ||
          !session.app ||
          !session.owner.allowControl
        )
          throw Error("当前没有等待确认的应用。");
        delete session.view.browserAlternative;
        await this.launch(session);
        return;
      case "stop":
        if (
          session.view.state !== "stop" ||
          !session.applicationRun ||
          !session.owner.allowControl
        )
          throw Error("当前没有等待确认退出的应用。");
        await this.stopApplication(session, session.applicationRun);
        return;
      case "allow": {
        if (session.view.state !== "confirm")
          throw Error("当前没有等待确认的窗口。");
        const choice = command.windowId
          ? session.choices.find((window) => window.id === command.windowId)
          : session.choices.length === 1
            ? session.choices[0]
            : undefined;
        if (!choice) throw Error("请选择这次允许操作的窗口。");
        delete session.view.browserAlternative;
        await this.bind(session, choice);
        return;
      }
      case "resume":
        if (
          !["paused", "handoff"].includes(session.view.state) ||
          !session.window
        )
          throw Error("这次电脑操作无法继续。");
        await this.resume(session);
    }
  }

  private async launch(session: Session) {
    this.transition(session, "launching");
    try {
      this.requireUnlocked();
      const onlyStart = session.view.applicationAction === "start";
      const record = await this.trackNativeAction(
        session,
        this.applications.start(
          this.applicationScope(session.owner),
          session.app!,
          !onlyStart,
        ),
      );
      session.applicationRun = record;
      if (!this.current(session) || session.view.state !== "launching") return;
      if (onlyStart) {
        const deadline = Date.now() + 4000;
        let value = await this.applications.status(record);
        while (
          !value.windowReady &&
          // A just-launched process can have an instance token before the
          // desktop's running-app list catches up. Poll the same process only.
          (value.running ||
            !record.process ||
            record.disposition === "started") &&
          Date.now() < deadline &&
          this.current(session) &&
          session.view.state === "launching"
        ) {
          await delay(250);
          if (!this.current(session) || session.view.state !== "launching")
            return;
          value = await this.applications.status(record);
        }
        if (this.current(session) && session.view.state === "launching") {
          session.accept({ value });
          this.end(session, "应用启动已处理。");
        }
        return;
      }
      for (let attempt = 0; attempt < 20; attempt++) {
        if (!this.current(session) || session.view.state !== "launching")
          return;
        const windows = await this.windowsFor(session);
        if (!this.current(session) || session.view.state !== "launching")
          return;
        if (windows.length === 1) {
          await this.bind(session, windows[0]);
          return;
        }
        if (windows.length > 1) {
          this.offerWindows(session, windows);
          return;
        }
        await delay(240);
      }
      throw new ComputerDriverError(
        "window_unavailable",
        "应用正在运行，当前桌面没有可操作的窗口。请将目标窗口切到前台后继续。",
      );
    } catch (error) {
      if (this.current(session) && session.view.state === "launching")
        this.end(session, error instanceof Error ? error : "应用未能打开。");
    }
  }

  private async stopApplication(session: Session, record: ApplicationRun) {
    this.transition(session, "stopping");
    try {
      this.requireUnlocked();
      const value = await this.trackNativeAction(
        session,
        this.applications.stop(record),
      );
      if (this.current(session) && session.view.state === "stopping") {
        session.accept({ value });
        this.end(session, "应用退出已处理。");
      }
    } catch (error) {
      if (this.current(session) && session.view.state === "stopping")
        this.end(
          session,
          error instanceof Error ? error.message : "应用未能退出。",
        );
    }
  }

  private async bind(session: Session, window: NativeComputerWindow) {
    session.window = window;
    session.view.window = {
      id: window.id,
      application: session.app?.name ?? window.application,
      title: window.title,
    };
    session.view.windows = [];
    await this.resume(session);
  }

  private async resume(session: Session) {
    if (!session.window) return;
    this.transition(session, "resuming");
    try {
      if (!this.hasPermission(session.view.access))
        throw Error("请先在系统设置中补齐需要的权限。");
      if (
        session.view.access === "control" &&
        session.view.inputMode === "foreground"
      ) {
        const result = await this.nativeAction<{ focused: boolean }>(session, {
          operation: "focus",
          window: session.window,
        });
        if (!this.current(session) || session.view.state !== "resuming") return;
        if (!result.focused) {
          this.transition(session, "resuming", "切换到目标窗口后继续。");
          return;
        }
      }
      if (!this.current(session) || session.view.state !== "resuming") return;
      this.activate(session);
    } catch (error) {
      if (this.current(session) && session.view.state === "resuming")
        await this.interrupt(
          session,
          "handoff",
          error instanceof Error ? error.message : "目标窗口无法继续。",
        );
    }
  }

  private activate(session: Session) {
    session.observation = undefined;
    session.repeatInputStamp = undefined;
    this.transition(session, "active");
    session.accept({
      value: {
        sessionId: session.view.id,
        window: session.view.window,
        windowTool: "selfme_computer",
        access: session.view.access,
        ...(session.applicationRun
          ? { applicationRunId: session.applicationRun.id }
          : {}),
        observeAgain: true,
      },
    });
  }

  private transition(
    session: Session,
    state: ComputerSessionView["state"],
    reason?: string,
  ) {
    session.view = {
      ...session.view,
      state,
      revision: session.view.revision + 1,
      reason,
    };
    session.view.activity =
      state === "active" ? { phase: "waiting", since: Date.now() } : undefined;
    if (state === "active") {
      for (const wake of session.waiting) wake();
      session.waiting.clear();
    }
    this.publish();
  }

  private suspend(
    session: Session,
    state: "paused" | "handoff",
    reason: string,
  ) {
    session.observation = undefined;
    session.repeating?.abort();
    session.hovering?.abort();
    delete session.view.hoverUntil;
    this.clearPointer();
    this.transition(session, state, reason);
  }

  private async interrupt(
    session: Session,
    state: "paused" | "handoff",
    reason: string,
    reuseWindow = true,
  ) {
    this.suspend(session, state, reason);
    await session.owner.interrupt?.(reason, reuseWindow);
  }

  ownsWindow(runId: string) {
    const session = this.session;
    return (
      !!session &&
      session.owner.runId === runId &&
      !session.view.applicationAction &&
      this.current(session)
    );
  }

  preparePause(runId: string, reason: string, reuseWindow: boolean) {
    const session = this.session;
    this.pausedWindows.delete(runId);
    if (session?.owner.runId !== runId) return false;
    if (reuseWindow && session.owner.scopeKey && session.window?.instance) {
      this.pausedWindows.set(runId, {
        sessionId: session.view.id,
        applicationRun: session.applicationRun,
        hover: session.hover,
        scopeKey: session.owner.scopeKey,
        query: session.applicationQuery,
        title: session.title,
        access: session.view.access,
        inputMode: session.view.inputMode,
        app: session.app,
        window: session.window,
        armed: false,
      });
    }
    if (!["paused", "handoff"].includes(session.view.state))
      this.suspend(session, "paused", reason);
    return true;
  }

  prepareAdjustment(runId: string, nextScopeKey: string) {
    const session = this.session;
    if (session?.owner.runId === runId && session.view.state === "active")
      this.preparePause(runId, "正在按你的指令调整余下的点击。", true);
    const grant = this.pausedWindows.get(runId);
    if (grant && !grant.armed) {
      grant.scopeKey = nextScopeKey;
      grant.adjustment = true;
    }
  }

  armResume(runId: string, scopeKey: string) {
    const grant = this.pausedWindows.get(runId);
    if (grant?.scopeKey === scopeKey) grant.armed = true;
    else this.pausedWindows.delete(runId);
  }

  endRun(runId: string) {
    this.pausedWindows.delete(runId);
    if (this.session?.owner.runId === runId)
      this.end(this.session, "任务已结束。");
  }

  private clearPointer() {
    this.pointer = null;
    this.pointerTarget = undefined;
  }

  pendingAction(runId: string) {
    return this.nativeActions.get(runId);
  }

  private requireUnlocked() {
    if (this.locked)
      throw new ComputerDriverError("screen_locked", COMPUTER_REQUIRES_UNLOCK);
  }

  private nativeAction<T>(
    session: Session,
    request: Parameters<ComputerDriver["call"]>[0],
  ) {
    this.requireUnlocked();
    return this.trackNativeAction(session, this.driver.call<T>(request));
  }

  private trackNativeAction<T>(session: Session, action: Promise<T>) {
    const runId = session.owner.runId;
    const previous = this.nativeActions.get(runId);
    const completed = action.then(
      () => {},
      () => {},
    );
    const settled = (
      previous ? Promise.all([previous, completed]).then(() => {}) : completed
    ).finally(() => {
      if (this.nativeActions.get(runId) === settled)
        this.nativeActions.delete(runId);
    });
    this.nativeActions.set(runId, settled);
    return action;
  }

  private async untilActive(session: Session) {
    if (this.current(session) && session.view.state !== "active")
      await new Promise<void>((wake) => session.waiting.add(wake));
    if (!this.current(session) || session.view.state !== "active")
      throw Error("电脑操作已结束。");
  }

  private async observe(
    session: Session,
    revision: number,
    screenshot: boolean,
  ): Promise<ComputerResult> {
    this.requireUnlocked();
    session.observation = undefined;
    const result = await this.nativeAction<NativeComputerObservation>(session, {
      operation: "observe",
      window: session.window!,
      screenshot,
    });
    this.assertRevision(session, revision);
    const target = session.window!;
    if (
      result.window.id !== target.id ||
      result.window.pid !== target.pid ||
      (target.instance && result.window.instance !== target.instance) ||
      result.window.application !== target.application ||
      isSelfMeApplication(result.window.application)
    )
      throw new ComputerDriverError(
        "target_mismatch",
        "目标窗口已经变化。已停止操作，请重新确认目标。",
      );
    if (screenshot && !result.png)
      throw Error("这个窗口没有返回可读取的画面。");
    session.window = result.window;
    if (
      session.view.window &&
      session.view.window.title !== result.window.title
    ) {
      session.view.window = {
        ...session.view.window,
        title: result.window.title,
      };
      this.publish();
    }
    const elements = new Map(
      result.elements.map((element, index) => [
        `control-${index + 1}`,
        element,
      ]),
    );
    const id = randomUUID();
    session.observation = {
      id,
      at: Date.now(),
      window: result.window,
      elements,
    };
    session.windowMisses = 0;
    return {
      value: {
        sessionId: session.view.id,
        observationId: id,
        observationValidForMs: 60000,
        ...(session.hover ? { lastHover: session.hover } : {}),
        window: session.view.window,
        coordinates: "normalized window coordinates",
        guidance:
          "Use selfme_computer only. Act within 60 seconds of this observation or observe again. For timed clicks, use operation=repeat with the returned refs (max 20, count * intervalMs <= 60000). Use a control ref or normalized point. For timed hover, use action.kind=move with durationMs. Do not use native CUA, shell, or sleep scripts.",
        width: result.width,
        height: result.height,
        elements: [...elements].map(
          ([ref, { path: _path, bounds, ...element }]) => {
            const frame = result.window.bounds;
            const clip = (value: number) => Math.max(0, Math.min(1, value));
            const left = bounds && clip((bounds.x - frame.x) / frame.width);
            const top = bounds && clip((bounds.y - frame.y) / frame.height);
            return {
              ...element,
              ref,
              bounds:
                bounds && left !== undefined && top !== undefined
                  ? {
                      x: left,
                      y: top,
                      width:
                        clip(
                          (bounds.x + bounds.width - frame.x) / frame.width,
                        ) - left,
                      height:
                        clip(
                          (bounds.y + bounds.height - frame.y) / frame.height,
                        ) - top,
                    }
                  : undefined,
            };
          },
        ),
      },
      image: result.png
        ? {
            type: "inputImage",
            imageUrl: `data:image/png;base64,${result.png}`,
          }
        : undefined,
    };
  }

  private async act(
    session: Session,
    revision: number,
    call: ComputerUseCall,
  ): Promise<ComputerResult> {
    const observation = this.controlObservation(session, call.observationId);
    const action = call.action;
    if (!action) throw Error("请选择电脑操作。");
    const element = action.ref
      ? observation.elements.get(action.ref)
      : undefined;
    if (action.ref && !element) throw Error("找不到这个控件，请重新观察。");
    if (element?.protected)
      throw new ComputerDriverError(
        "protected",
        "请接手完成这个受保护的输入。",
      );
    if (
      (action.kind === "click" ||
        action.kind === "move" ||
        action.kind === "drag" ||
        action.kind === "scroll") &&
      !element &&
      !action.point
    )
      throw Error("请指定要操作的控件或窗口坐标。");
    if (
      (action.kind === "drag" && !action.destination) ||
      (action.kind === "type" && !action.text) ||
      (action.kind === "key" && !action.key) ||
      (action.kind === "scroll" && !action.deltaX && !action.deltaY)
    )
      throw Error("电脑操作参数不完整。");
    session.observation = undefined;
    const result = await this.performAction(
      session,
      observation,
      action,
      element,
    );
    this.assertRevision(session, revision);
    this.showActionPointer(result, action.kind);
    if (action.kind === "move" && action.durationMs)
      return this.holdPointer(
        session,
        revision,
        observation.window,
        element,
        result,
        action.durationMs,
      );
    return {
      value: {
        performed: true,
        verified: result.verified === true,
        operation: action.kind,
        observeAgain: true,
      },
    };
  }

  private async holdPointer(
    session: Session,
    revision: number,
    window: NativeComputerWindow,
    element: NativeComputerElement | undefined,
    result: NativeComputerResult,
    durationMs: number,
  ): Promise<ComputerResult> {
    const controller = new AbortController();
    const progress: HoverProgress = {
      durationMs,
      elapsedMs: 0,
      completed: false,
    };
    session.hovering = controller;
    session.hover = progress;
    // The duration starts with the first confirmed sample, not dispatch.
    // Never move back automatically if the user takes the mouse.
    let started: number | undefined;
    let previous: number | undefined;
    let awaySince: number | undefined;
    let inputStamp = result.inputStamp;
    let takeover = false;
    const deadline = performance.now() + durationMs * 2 + 30000;
    let reason = "悬停已中断，请重新确认目标位置。";
    try {
      if (!result.point) throw Error(reason);
      while (true) {
        await delay(
          started === undefined && awaySince === undefined
            ? 65
            : Math.min(250, durationMs - progress.elapsedMs),
          undefined,
          { signal: controller.signal },
        );
        this.assertRevision(session, revision);
        this.requireUnlocked();
        const state = await this.driver.call<{
          focused: boolean;
          pointerAtTarget?: boolean;
          pointerVisible?: boolean;
          targetChanged?: boolean;
          userIntervened?: boolean;
          inputStamp?: string;
        }>({
          operation: "state",
          window,
          checkFocus: true,
          trackPointer: true,
          inputStamp,
          pointer: result.point,
          element,
        });
        this.assertRevision(session, revision);
        const now = performance.now();
        inputStamp = state.focused ? state.inputStamp : undefined;
        if (state.userIntervened) {
          takeover = true;
          reason = "你正在操作目标窗口，电脑操作已暂停。";
          throw Error(reason);
        }
        if (state.targetChanged || now > deadline) throw Error(reason);
        if (
          !state.focused ||
          !state.pointerAtTarget ||
          (previous !== undefined && now - previous > 2000)
        ) {
          const message = !state.focused
            ? "回到目标窗口并移回目标后，悬停会重新计时。"
            : "鼠标回到目标后，悬停会重新计时。";
          if (awaySince === undefined) {
            awaySince = now;
            started = undefined;
            delete session.view.hoverUntil;
            this.pointer = null;
          }
          previous = now;
          if (session.view.reason !== message) {
            session.view.reason = message;
            this.publish();
          }
          if (now - awaySince >= 15000) {
            reason = "未能恢复悬停，已暂停。请确认目标位置后继续。";
            throw Error(reason);
          }
          continue;
        }
        previous = now;
        if (started === undefined) {
          if (awaySince !== undefined) {
            progress.restarts = (progress.restarts ?? 0) + 1;
            awaySince = undefined;
            session.view.reason = undefined;
            this.pointer =
              state.pointerVisible === false
                ? null
                : (this.pointerTarget ?? null);
          }
          started = now;
          session.view.hoverUntil = Date.now() + durationMs;
          this.publish();
        }
        progress.elapsedMs = Math.min(durationMs, Math.floor(now - started));
        if (progress.elapsedMs >= durationMs) break;
      }
      progress.completed = true;
      return {
        value: {
          performed: true,
          operation: "move",
          hover: progress,
          verified: true,
          observeAgain: true,
        },
      };
    } catch (error) {
      if (
        controller.signal.aborted ||
        !this.current(session) ||
        session.view.revision !== revision
      )
        reason = session.view.reason ?? "悬停已中断，请重新确认目标位置。";
      else {
        if (error instanceof ComputerDriverError) reason = error.message;
        await this.interrupt(session, takeover ? "handoff" : "paused", reason);
      }
      throw new HoverStopped(reason, progress);
    } finally {
      session.hovering = undefined;
      delete session.view.hoverUntil;
      if (this.current(session)) this.publish();
    }
  }

  private performAction(
    session: Session,
    observation: Observation,
    action: ComputerAction,
    element: NativeComputerElement | undefined,
    requireControlPress = false,
  ) {
    return this.nativeAction<NativeComputerResult>(session, {
      operation: "act",
      window: observation.window,
      action,
      element,
      inputMode: session.view.inputMode ?? "foreground",
      ...(requireControlPress ? { requireControlPress } : {}),
    });
  }

  private showActionPointer(
    result: NativeComputerResult,
    kind: ComputerAction["kind"],
  ) {
    if (!result.point) return;
    const mode =
      kind === "click" ? "click" : kind === "move" ? "hover" : "move";
    this.pointerTarget = { ...result.point, at: Date.now(), mode };
    this.pointer = result.pointerVisible === false ? null : this.pointerTarget;
    this.publish();
  }

  private async repeatClicks(
    session: Session,
    revision: number,
    id: string | undefined,
    { refs, count, intervalMs }: ComputerRepeat,
    onProgress?: ComputerOwner["repeatProgress"],
  ): Promise<ComputerResult> {
    const observation = this.controlObservation(session, id);
    const targets = refs.map((ref) => {
      const control = observation.elements.get(ref);
      if (control?.protected)
        throw new ComputerDriverError(
          "protected",
          "请接手完成这个受保护的输入。",
        );
      if (!control?.press || !control.bounds)
        throw new ComputerDriverError(
          "control_changed",
          "目标控件已变化，请重新观察。",
        );
      return control;
    });
    session.observation = undefined;
    session.repeated = true;
    const controller = new AbortController();
    session.repeating = controller;
    const actions: ComputerRepeatProgress["actions"] = [];
    let waitingForClick = false;
    const progress = (): ComputerRepeatProgress => ({
      count,
      intervalMs,
      completed: actions.length,
      actions: actions.slice(),
      ...(waitingForClick ? { lastClickUncertain: true } : {}),
    });
    const deadline = performance.now() + MAX_COMPUTER_REPEAT_MS;
    let nextAt = performance.now();
    try {
      onProgress?.(progress());
      for (let index = 0; index < count; index++) {
        if (index > 0) {
          const remaining = Math.ceil(Math.max(0, nextAt - performance.now()));
          await delay(remaining, undefined, { signal: controller.signal });
        }
        this.assertRevision(session, revision);
        const started = performance.now();
        if (started >= deadline)
          throw new ComputerDriverError(
            "repeat_time_elapsed",
            "连续点击已到时，请检查实际结果。",
          );
        const startedAtMs = Date.now();
        const target = index % targets.length;
        waitingForClick = true;
        const result = await this.performAction(
          session,
          observation,
          { kind: "click", ref: refs[target] },
          targets[target],
          true,
        );
        waitingForClick = false;
        session.repeatInputStamp = result.inputStamp;
        actions.push({ startedAtMs, completedAtMs: Date.now() });
        if (session.view.activity?.phase === "repeat")
          session.view.activity.clicks = { completed: actions.length, count };
        onProgress?.(progress());
        this.assertRevision(session, revision);
        this.showActionPointer(result, "click");
        nextAt = started + intervalMs;
      }
      return {
        value: {
          performed: true,
          operation: "repeat",
          repeat: progress(),
          observeAgain: true,
        },
      };
    } catch (error) {
      const receipt = progress();
      if (waitingForClick) onProgress?.(receipt);
      if (
        controller.signal.aborted ||
        !this.current(session) ||
        session.view.revision !== revision
      )
        throw new ComputerRepeatError(
          "work_stopped",
          "连续点击已停止，请检查已执行的操作。",
          receipt,
        );
      this.clearPointer();
      this.publish();
      throw error instanceof ComputerDriverError
        ? new ComputerRepeatError(error.code, error.message, receipt)
        : new ComputerRepeatError(
            "action_uncertain",
            "未能核对最后一次点击，请检查实际结果。",
            receipt,
          );
    } finally {
      session.repeating = undefined;
      session.repeatInputStamp = undefined;
    }
  }

  private controlObservation(session: Session, id?: string) {
    if (!session.owner.allowControl || session.view.access !== "control")
      throw Error("这个窗口只允许观察。");
    const observation = session.observation;
    if (
      !observation ||
      observation.id !== id ||
      Date.now() - observation.at > 60000
    )
      throw new ComputerDriverError(
        "stale_observation",
        "窗口观察结果已变化，请先重新观察。",
      );
    return observation;
  }

  private async closeWindow(session: Session, revision: number, id?: string) {
    const { window } = this.controlObservation(session, id);
    session.observation = undefined;
    this.clearPointer();
    this.publish();
    const result = await this.nativeAction<{ closed: boolean }>(session, {
      operation: "closeWindow",
      window,
    });
    this.assertRevision(session, revision);
    if (!result.closed) {
      await this.interrupt(
        session,
        "handoff",
        "窗口仍然打开，请接手处理窗口中的提示。",
      );
      return { value: { closed: false, performed: false } };
    }
    this.end(session, "目标窗口已关闭。");
    return { value: { closed: true, verified: true } };
  }

  private assertRevision(session: Session, revision: number) {
    if (
      !this.current(session) ||
      session.view.revision !== revision ||
      session.view.state !== "active"
    )
      throw new ComputerDriverError(
        "work_stopped",
        "电脑操作状态已经改变，请再次观察窗口。",
      );
  }

  private async checkFocus() {
    if (this.locked) return;
    this.reconcile();
    const session = this.session;
    const awaitingFocus =
      session?.view.state === "resuming" && !!session.view.reason;
    const foreground = session?.view.inputMode === "foreground";
    if (
      !session?.window ||
      (session.busy && !session.repeating) ||
      session.checkingFocus ||
      (session.view.state !== "active" && !awaitingFocus) ||
      session.view.access !== "control" ||
      (!foreground && !this.pointerTarget)
    )
      return;
    session.checkingFocus = true;
    const revision = session.view.revision;
    try {
      const target = this.pointerTarget;
      const samplingRepeat = !!(session.repeating && target);
      const stamp = session.repeatInputStamp;
      const result = await this.driver.call<{
        focused: boolean;
        pointerVisible?: boolean;
        pointerAtTarget?: boolean;
        inputStamp?: string;
        userIntervened?: boolean;
      }>({
        operation: "state",
        window: session.window,
        checkFocus: foreground || samplingRepeat,
        ...(samplingRepeat || (foreground && target?.mode === "hover")
          ? { trackPointer: true, inputStamp: stamp }
          : {}),
        pointer: target && { x: target.x, y: target.y },
      });
      if (!this.current(session) || revision !== session.view.revision) return;
      if (
        samplingRepeat &&
        session.repeating &&
        target === this.pointerTarget
      ) {
        session.repeatInputStamp = result.focused
          ? result.inputStamp
          : undefined;
        if (result.userIntervened) {
          await this.interrupt(
            session,
            "handoff",
            "你正在操作目标窗口，电脑操作已暂停。",
          );
          return;
        }
      }
      if (session.busy && !session.repeating) return;
      if (
        target &&
        this.pointerTarget === target &&
        result.pointerVisible !== undefined
      ) {
        const visible =
          result.pointerVisible &&
          (samplingRepeat || result.pointerAtTarget !== false)
            ? target
            : null;
        if (this.pointer !== visible) {
          this.pointer = visible;
          this.publish();
        }
      }
      if (awaitingFocus) {
        if (result.focused && this.hasPermission(session.view.access))
          this.activate(session);
      } else if (foreground && !result.focused && !session.busy) {
        session.observation = undefined;
        this.clearPointer();
        this.transition(session, "resuming", "切换到目标窗口后继续。");
      } else if (foreground && !result.focused) {
        await this.interrupt(
          session,
          "paused",
          "目标窗口已失焦，电脑操作已暂停。",
        );
      }
    } catch (error) {
      if (this.current(session) && revision === session.view.revision)
        await this.interrupt(
          session,
          "handoff",
          error instanceof Error ? error.message : "目标窗口暂不可用。",
        );
    } finally {
      session.checkingFocus = false;
    }
  }

  reconcile() {
    if (this.session && !this.current(this.session))
      this.end(this.session, "这次工作已经停下。");
  }

  private end(session: Session, reason: string | Error) {
    if (this.session !== session) return;
    this.session = undefined;
    const draining = this.pendingAction(session.owner.runId);
    if (draining) void draining.then(session.releaseDisplay);
    else session.releaseDisplay();
    session.repeating?.abort();
    session.hovering?.abort();
    delete session.view.hoverUntil;
    clearInterval(this.timer);
    this.timer = undefined;
    this.clearPointer();
    session.reject(typeof reason === "string" ? Error(reason) : reason);
    for (const wake of session.waiting) wake();
    session.waiting.clear();
    this.publish();
  }

  close() {
    this.closed = true;
    if (this.displayOwner) this.releaseDisplay(this.displayOwner);
    clearTimeout(this.recheck);
    if (this.session) this.end(this.session, "应用正在退出。");
    this.driver.close();
    this.pausedWindows.clear();
  }
}
