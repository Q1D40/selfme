import { ErrorNotice } from "./ErrorNotice.tsx";
import { useEffect, useRef, useState } from "react";
import type { RendererCommand } from "../../../packages/contracts/src/contracts.ts";
import type {
  ComputerPermission,
  ComputerSessionCommand,
  ComputerSessionView,
  ComputerUseView,
} from "../../../packages/contracts/src/computer-use.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { SettingSelect } from "./SettingSelect.tsx";
import { useLocale, useT } from "./localization.tsx";
import "./computer-use.css";

type Command = (value: RendererCommand) => Promise<unknown>;
const labels = { screen: "屏幕录制", input: "辅助功能" } as const;
const permissionState = {
  checking: "正在检查…",
  granted: "已开启",
  required: "需要授权",
  unavailable: "暂不可用",
} as const;

function useComputerCommand(command: Command, view?: ComputerUseView) {
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<{
    message: string;
    permission?: ComputerPermission;
  }>();
  async function send(value: RendererCommand) {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setFailure(undefined);
    try {
      await command(value);
    } catch (cause) {
      setFailure({
        message: cause instanceof Error ? cause.message : String(cause),
        permission:
          value.type === "computer.permissions.request"
            ? value.permission
            : undefined,
      });
    } finally {
      lock.current = false;
      setPending(false);
    }
  }
  const error =
    failure?.permission && view?.permissions[failure.permission] === "granted"
      ? undefined
      : failure?.message;
  return { pending, error, send };
}

function ComputerPermissionButton({
  view,
  permission,
  pending,
  send,
  className,
}: {
  view: ComputerUseView;
  permission: ComputerPermission;
  pending: boolean;
  send: Command;
  className: string;
}) {
  const tr = useT();
  const locale = useLocale();
  const asking = view.askingPermission === permission;
  const label = asking ? tr("正在开启…") : locale === "en" ? "Enable" : "开启";
  return (
    <button
      type="button"
      className={className}
      disabled={pending || view.screenLocked || !!view.askingPermission}
      aria-busy={asking}
      aria-label={label + " · " + tr(labels[permission])}
      onClick={() =>
        void send({ type: "computer.permissions.request", permission })
      }
    >
      {label}
    </button>
  );
}

export function ComputerSettings({
  view,
  command,
}: {
  view?: ComputerUseView;
  command: Command;
}) {
  const tr = useT();
  const { pending, error, send } = useComputerCommand(command, view);
  return (
    <section
      className="settings-group computer-settings"
      aria-label={tr("电脑操作设置")}
    >
      {view ? (
        <>
          <div className="ui-group">
            {(["screen", "input"] as const).map((permission) => {
              const state = view.permissions[permission];
              const name =
                view.platform === "darwin"
                  ? labels[permission]
                  : permission === "screen"
                    ? "窗口捕获"
                    : "鼠标和键盘";
              return (
                <div className="ui-setting-row" key={permission}>
                  <div>
                    <span className="ui-setting-title">{tr(name)}</span>
                    <p className="ui-hint">
                      {tr(
                        permission === "screen"
                          ? "查看本次选定的窗口。"
                          : "在你确认后操作目标窗口。",
                      )}
                    </p>
                  </div>
                  <div
                    className="computer-permission-state"
                    data-state={state}
                    aria-live="polite"
                  >
                    {state === "required" && view.platform === "darwin" ? (
                      <ComputerPermissionButton
                        view={view}
                        permission={permission}
                        pending={pending}
                        send={send}
                        className="ui-button ui-button--outline ui-button--small"
                      />
                    ) : (
                      <span>
                        {tr(
                          view.platform === "win32" && state === "granted"
                            ? "可用"
                            : permissionState[state],
                        )}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          {view.platform === "win32" && (
            <div className="computer-settings-footer">
              <button
                type="button"
                className="text-button"
                disabled={pending || view.screenLocked}
                onClick={() =>
                  void send({ type: "computer.permissions.refresh" })
                }
              >
                {tr("检查权限")}
              </button>
            </div>
          )}
        </>
      ) : (
        <p className="ui-hint">{tr("当前应用无法使用电脑操作。")}</p>
      )}
      {(error || view?.error) && (
        <ErrorNotice
          error={error || view?.error}
          className="ui-error"
          role="alert"
        />
      )}
    </section>
  );
}

function HoverCountdown({ until }: { until: number }) {
  const tr = useT();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [until]);
  const seconds = Math.max(0, Math.ceil((until - now) / 1000));
  return (
    <p className="ui-hint" role="timer">
      {seconds
        ? tr(
            "正在悬停，剩余 {0}",
            `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`,
          )
        : tr("正在核对悬停结果…")}
    </p>
  );
}

export function ComputerSession({
  view,
  session,
  tool,
  command,
}: {
  view: ComputerUseView;
  session: ComputerSessionView;
  tool?: string;
  command: Command;
}) {
  const tr = useT();
  const { pending, error, send } = useComputerCommand(command, view);
  const [selected, setSelected] = useState("");
  const { state, access } = session;
  const activity =
    state === "active" && !session.reason && !session.hoverUntil
      ? session.activity
      : undefined;
  const waitingSince =
    activity?.phase === "waiting" ? activity.since : undefined;
  const [, tick] = useState(0);
  useEffect(() => {
    if (waitingSince === undefined) return;
    const interval = setInterval(() => tick((v) => v + 1), 1000);
    return () => clearInterval(interval);
  }, [waitingSince]);
  const waitSeconds =
    waitingSince === undefined
      ? 0
      : Math.floor((Date.now() - waitingSince) / 1000);
  const waiting = waitSeconds >= 2;
  const clicks = activity?.clicks;
  const target =
    session.window?.title || session.window?.application || session.application;
  const input = access === "control";
  const offerBrowser =
    session.browserAlternative &&
    (state === "confirm" ||
      state === "launch" ||
      (state === "permission" &&
        (view.permissions.screen === "required" ||
          view.permissions.input === "required" ||
          view.permissions.screen === "unavailable" ||
          view.permissions.input === "unavailable")));
  const required = (
    ["screen", ...(input ? ["input" as const] : [])] as ComputerPermission[]
  ).find((permission) => view.permissions[permission] === "required");
  const selectedWindow =
    session.windows.find((window) => window.id === selected) ??
    (session.windows.length === 1 ? session.windows[0] : undefined);
  const control = (action: ComputerSessionCommand["action"]) =>
    send({
      type: "computer.session.control",
      action,
      runId: session.runId,
      sessionId: session.id,
      revision: session.revision,
      ...(action === "allow" && selectedWindow
        ? { windowId: selectedWindow.id }
        : {}),
    });
  const title = offerBrowser
    ? tr("选择 {0} 窗口", session.application)
    : tr(
        {
          permission: "需要电脑操作权限",
          confirm: input ? "允许操作窗口？" : "允许查看窗口？",
          launch: "允许打开 {0}？",
          launching: "正在打开 {0}…",
          stop: "允许退出 {0}？",
          stopping: "正在退出 {0}…",
          foreground: "需要使用前台鼠标和键盘",
          active: session.reason
            ? "等待恢复悬停"
            : input
              ? "正在操作 {0}"
              : "正在查看 {0}",
          resuming: session.reason
            ? "等待目标窗口回到前台"
            : "正在确认目标窗口…",
          paused: "电脑操作已暂停",
          handoff: "等你操作完再继续",
        }[state],
        target,
      );
  const inputNotice =
    !offerBrowser &&
    !session.applicationAction &&
    input &&
    view.platform === "win32"
      ? tr("电脑操作将使用当前桌面的鼠标和键盘。")
      : undefined;
  const detail = offerBrowser
    ? tr(
        state === "confirm" && session.windows.length === 0
          ? "没有找到可操作的窗口。独立窗口使用网页指针，不会移动你的鼠标。"
          : view.platform === "win32"
            ? "AI 工具能看到所选窗口的内容。独立窗口有自己的指针，操作应用窗口会使用系统鼠标和键盘。"
            : "AI 工具能看到所选窗口的内容。独立窗口使用网页指针，不会移动你的鼠标。",
      )
    : state === "permission"
      ? required
        ? tr("开启{0}后，确认「{1}」窗口。", tr(labels[required]), target)
        : tr("正在核对「{0}」所需的权限。", target)
      : state === "confirm" ||
          (state === "launch" && !session.applicationAction)
        ? tr("本轮 AI 工具会收到所选窗口的内容。")
        : session.reason;
  return (
    <section
      className="computer-session"
      data-state={state}
      aria-label={tr("电脑操作")}
    >
      <div className="computer-session-icon" aria-hidden="true">
        {waiting ||
        activity?.phase === "observe" ||
        state === "resuming" ||
        state === "launching" ||
        state === "stopping" ? (
          <span className="ui-spinner" />
        ) : (
          <DesignIcon name="ai-pointer" />
        )}
      </div>
      <div className="computer-session-content">
        <div role="status" aria-live="polite">
          <div className="computer-session-title">
            {waiting
              ? tr("已连接 {0}", target)
              : activity?.phase === "observe"
                ? tr("正在查看 {0}", target)
                : title}
          </div>
          {waiting && (
            <p className="ui-hint">
              {waitSeconds >= 15 && tool
                ? tr("正在等待 {0} 响应", tool)
                : tr("正在准备下一步操作")}{" "}
              {waitSeconds >= 15 && (
                <span
                  aria-hidden="true"
                  style={{ fontVariantNumeric: "tabular-nums" }}
                >
                  {tr("· {0} 秒", waitSeconds)}
                </span>
              )}
            </p>
          )}
          {clicks && (
            <p className="ui-hint">
              {tr("本组已点击 {0} / {1} 次", clicks.completed, clicks.count)}
            </p>
          )}
          {state === "confirm" &&
            selectedWindow &&
            session.windows.length <= 1 && (
              <p
                className="computer-session-window"
                title={selectedWindow.title}
              >
                {offerBrowser
                  ? tr(
                      "已有窗口 · {0}",
                      selectedWindow.title || selectedWindow.application,
                    )
                  : selectedWindow.title || selectedWindow.application}
              </p>
            )}
          {detail && <p className="ui-hint">{tr(detail)}</p>}
          {inputNotice && (state === "confirm" || state === "launch") && (
            <p className="ui-hint">{inputNotice}</p>
          )}
        </div>
        {state === "confirm" && session.windows.length > 1 && (
          <SettingSelect
            label={tr("目标窗口")}
            value={selectedWindow?.id ?? ""}
            disabled={pending}
            options={[
              { value: "", label: tr("选择窗口"), disabled: true },
              ...session.windows.map((window) => ({
                value: window.id,
                label: window.title || window.application,
              })),
            ]}
            onSelect={setSelected}
          />
        )}
        {state === "active" && session.hoverUntil && (
          <HoverCountdown until={session.hoverUntil} />
        )}
        <div className="computer-session-actions">
          {offerBrowser && (
            <button
              type="button"
              className="ui-button ui-button--small"
              disabled={pending}
              onClick={() => void control("browser")}
            >
              {tr("使用独立窗口")}
            </button>
          )}
          {offerBrowser &&
            state === "permission" &&
            view.platform === "darwin" && (
              <button
                type="button"
                className="ui-button ui-button--ghost ui-button--small"
                disabled={pending}
                onClick={() => void control("desktop")}
              >
                {tr("授权操作应用窗口")}
              </button>
            )}
          {!offerBrowser &&
            state === "permission" &&
            required &&
            view.platform === "darwin" && (
              <ComputerPermissionButton
                view={view}
                permission={required}
                pending={pending}
                send={send}
                className="ui-button ui-button--small"
              />
            )}
          {state === "confirm" && session.windows.length > 0 && (
            <button
              type="button"
              className={
                offerBrowser
                  ? "ui-button ui-button--ghost ui-button--small"
                  : "ui-button ui-button--small"
              }
              disabled={pending || !selectedWindow}
              onClick={() => void control("allow")}
            >
              {tr(
                offerBrowser ? "操作所选窗口" : input ? "允许操作" : "允许查看",
              )}
            </button>
          )}
          {state === "active" && (
            <button
              type="button"
              className="ui-button ui-button--ghost ui-button--small"
              disabled={pending}
              onClick={() => void control("pause")}
            >
              <DesignIcon name="pause" />
              {tr("暂停")}
            </button>
          )}
          {state === "foreground" && (
            <button
              type="button"
              className="ui-button ui-button--small"
              disabled={pending}
              onClick={() => void control("foreground")}
            >
              {tr("允许使用前台")}
            </button>
          )}
          {state === "launch" && (
            <button
              type="button"
              className={
                offerBrowser
                  ? "ui-button ui-button--ghost ui-button--small"
                  : "ui-button ui-button--small"
              }
              disabled={pending}
              onClick={() => void control("launch")}
            >
              {tr(
                session.applicationAction === "start"
                  ? "打开应用"
                  : "允许打开并操作",
              )}
            </button>
          )}
          {state === "stop" && (
            <button
              type="button"
              className="ui-button ui-button--small"
              disabled={pending}
              onClick={() => void control("stop")}
            >
              {tr("退出应用")}
            </button>
          )}
          {(state === "paused" || state === "handoff") && (
            <button
              type="button"
              className="ui-button ui-button--small"
              disabled={pending}
              onClick={() => void control("resume")}
            >
              {tr("继续操作")}
            </button>
          )}
          <button
            type="button"
            className="text-button"
            disabled={pending}
            onClick={() => void control("end")}
          >
            {tr(
              [
                "permission",
                "confirm",
                "foreground",
                "launch",
                "stop",
              ].includes(state)
                ? "取消"
                : "结束操作",
            )}
          </button>
        </div>
        {error && (
          <ErrorNotice error={error} className="ui-error" role="alert" />
        )}
      </div>
    </section>
  );
}
