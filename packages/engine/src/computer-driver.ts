import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import type {
  ComputerAction,
  ComputerPermission,
  ComputerWindowLabel,
} from "../../contracts/src/computer-use.ts";

export interface ComputerBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface NativeComputerWindow extends ComputerWindowLabel {
  pid: number;
  instance?: string;
  bounds: ComputerBounds;
}
export interface NativeComputerApp {
  id: string;
  name: string;
  path?: string;
  version?: string;
  running?: boolean;
  resolution?: string;
}
export interface NativeApplicationProcess {
  pid: number;
  instance: string;
}
export interface NativeApplicationState {
  running: boolean;
  windowReady: boolean;
  process?: NativeApplicationProcess;
}
export interface NativeApplicationLaunch {
  launched: boolean;
  disposition: "started" | "reused" | "requested";
  process?: NativeApplicationProcess;
}
export interface NativeComputerElement {
  path: number[];
  role: string;
  name: string;
  value?: string;
  press: boolean;
  editable: boolean;
  protected?: boolean;
  bounds?: ComputerBounds;
}
export interface NativeComputerObservation {
  window: NativeComputerWindow;
  elements: NativeComputerElement[];
  png?: string;
  width?: number;
  height?: number;
}
export interface NativeComputerResult {
  point?: { x: number; y: number };
  pointerVisible?: boolean;
  inputStamp?: string;
  verified?: boolean;
}
export type NativeComputerRequest =
  | { operation: "permissions" }
  | { operation: "requestPermission"; permission: ComputerPermission }
  | { operation: "resetPermission"; permission: ComputerPermission }
  | { operation: "find"; application: string }
  | {
      operation: "launch";
      applicationId: string;
      path?: string;
      resolution?: string;
      reopen?: boolean;
    }
  | {
      operation: "applicationState";
      applicationId: string;
      path?: string;
      process?: NativeApplicationProcess;
    }
  | {
      operation: "stopApplication";
      applicationId: string;
      path?: string;
      process: NativeApplicationProcess;
    }
  | {
      operation: "list";
      application: string;
      applicationId?: string;
      path?: string;
      process?: NativeApplicationProcess;
      title?: string;
    }
  | { operation: "focus"; window: NativeComputerWindow }
  | { operation: "closeWindow"; window: NativeComputerWindow }
  | {
      operation: "state";
      window: NativeComputerWindow;
      checkFocus: boolean;
      trackPointer?: boolean;
      inputStamp?: string;
      element?: NativeComputerElement;
      pointer?: { x: number; y: number };
    }
  | { operation: "observe"; window: NativeComputerWindow; screenshot: boolean }
  | {
      operation: "act";
      window: NativeComputerWindow;
      action: ComputerAction;
      element?: NativeComputerElement;
      inputMode: "window" | "foreground";
      requireControlPress?: boolean;
    };

export interface ComputerDriver {
  relinquishDisplay?(): boolean;
  platform: "darwin" | "win32";
  call<T>(request: NativeComputerRequest): Promise<T>;
  close(): void;
}

export class ComputerDriverError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }

  result() {
    const observeAgain = [
      "window_changed",
      "control_changed",
      "control_moved",
      "control_value_changed",
      "stale_observation",
      "input_focus",
      "input_unverified",
    ].includes(this.code);
    return {
      code: this.code,
      message: this.message,
      observeAgain,
      ...(this.code === "invalid_arguments" && {
        performed: false,
        retryable: true,
        guidance:
          'No input was sent. Call selfme_computer directly with operation, not a tool named observe or a command. No active window? Use {"operation":"open","application":"<requested application>","access":"control","launch":true} only for requested control. Once bound use {"operation":"observe","sessionId":"<id from open>"}. Then use the latest sessionId and observationId. Correct the failed arguments once. Never infer lack of support from invalid arguments.',
      }),
      ...(this.code === "stale_observation" && {
        performed: false,
        guidance:
          "This request did not send input. Call selfme_computer with operation=observe on the same sessionId. Verify the target and effects, then use fresh references within 60 seconds. Never replay earlier clicks.",
      }),
      ...(this.code === "input_focus" && {
        performed: false,
        guidance:
          "No input was sent. Observe once. Use the editable control ref for the intended non-sensitive field, or ask the user to focus it. Do not blindly retry, use shell or change apps.",
      }),
      ...(this.code === "window_unavailable" && {
        performed: false,
        guidance:
          "No desktop window was bound. Never launch scripts to inspect or activate other apps. For an explicitly requested desktop interaction, ask the user to show the target window or offer a visible dedicated page with its own pointer and wait for their choice. Do not repeat the failed request without a change.",
      }),
    };
  }
}

// macOS keeps screen capture authorization in the process that checked it.
// Application resolution tickets, on the other hand, live in the helper that
// issued them. Keep those tickets valid while recycling a stale capture helper.
export class NativeComputerDriver implements ComputerDriver {
  relinquishDisplay() {
    // ScreenCaptureKit cannot reliably share one app identity across two
    // capture helpers. Never recycle the app lookup channel or active input.
    return this.platform !== "darwin" || this.desktop.recycleIfIdle();
  }
  private readonly desktop: NativeComputerChannel;
  private readonly applications: NativeComputerChannel;
  private refreshPermissions = false;

  constructor(
    readonly platform: "darwin" | "win32",
    executable: string,
  ) {
    this.desktop = new NativeComputerChannel(executable);
    this.applications =
      platform === "darwin"
        ? new NativeComputerChannel(executable)
        : this.desktop;
  }

  async call<T>(request: NativeComputerRequest): Promise<T> {
    if (
      request.operation === "find" ||
      request.operation === "launch" ||
      request.operation === "applicationState" ||
      request.operation === "stopApplication"
    )
      return this.applications.call<T>(request);

    const check = request.operation === "permissions";
    const prompt =
      request.operation === "requestPermission" ||
      request.operation === "resetPermission";
    if (this.platform === "darwin" && (check || prompt)) {
      if (
        (this.refreshPermissions || request.operation === "resetPermission") &&
        this.desktop.recycleIfIdle()
      )
        this.refreshPermissions = false;
      // An explicit reset and the following request must not share the
      // process which cached the old TCC decision, even if the request fails.
      if (prompt) this.refreshPermissions = true;
      const result = await this.desktop.call<T>(request);
      if (check && !(result as { screen?: boolean })?.screen)
        this.refreshPermissions = true;
      return result;
    }
    return this.desktop.call<T>(request);
  }

  close() {
    this.desktop.close();
    if (this.applications !== this.desktop) this.applications.close();
  }
}

class NativeComputerChannel {
  private child?: ChildProcessWithoutNullStreams;
  private pending = new Map<
    string,
    {
      timer: NodeJS.Timeout;
      resolve(value: unknown): void;
      reject(error: Error): void;
    }
  >();
  private closed = false;

  constructor(private readonly executable: string) {}

  recycleIfIdle() {
    if (this.pending.size) return false;
    if (this.child) this.disconnect(this.child, Error("电脑操作已关闭。"));
    return true;
  }

  async call<T>(request: NativeComputerRequest): Promise<T> {
    if (this.closed) throw Error("电脑操作已关闭。");
    const child = this.child ?? this.start();
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () =>
          this.disconnect(child, Error("电脑操作暂未响应，请检查目标窗口。")),
        request.operation === "requestPermission" ? 120000 : 12000,
      );
      this.pending.set(id, {
        timer,
        resolve: (value) => resolve(value as T),
        reject,
      });
      child.stdin.write(JSON.stringify({ id, ...request }) + "\n", (error) => {
        if (error) this.disconnect(child, Error("无法连接电脑操作服务。"));
      });
    });
  }

  private start() {
    const child = spawn(this.executable, [], {
      stdio: "pipe",
      windowsHide: true,
    });
    this.child = child;
    child.stderr.resume();
    child.on("error", () =>
      this.disconnect(child, Error("无法启动电脑操作服务。")),
    );
    child.stdin.on("error", () =>
      this.disconnect(child, Error("电脑操作连接已中断。")),
    );
    child.on("exit", () =>
      this.disconnect(child, Error("电脑操作服务已退出。")),
    );
    createInterface({ input: child.stdout }).on("line", (line) => {
      try {
        if (line.length > 6 * 1024 * 1024)
          throw Error("Native reply too large");
        const response = JSON.parse(line) as {
          id: string;
          ok: boolean;
          value?: unknown;
          code?: string;
          error?: string;
        };
        if (this.child !== child || typeof response.ok !== "boolean") return;
        const pending = this.pending.get(response.id);
        if (!pending) return;
        this.pending.delete(response.id);
        clearTimeout(pending.timer);
        if (response.ok) pending.resolve(response.value);
        else
          pending.reject(
            new ComputerDriverError(
              response.code ?? "native_error",
              response.error ?? "电脑操作未能完成。",
            ),
          );
      } catch {
        this.disconnect(child, Error("无法读取电脑操作服务的结果。"));
      }
    });
    return child;
  }

  private disconnect(child: ChildProcessWithoutNullStreams, error: Error) {
    if (this.child !== child) return;
    this.child = undefined;
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  close() {
    this.closed = true;
    if (this.child) this.disconnect(this.child, Error("电脑操作已关闭。"));
  }
}
