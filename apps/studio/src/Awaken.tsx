import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  awakenShortcutChoice,
  type AwakenShortcutChoice,
  awakenKey,
  awakenPreferences,
  type AwakenPreferences,
  type AwakenFailure,
  type AwakenHost,
} from "../../../packages/contracts/src/awaken.ts";
import type { ComputerUseView } from "../../../packages/contracts/src/computer-use.ts";
import type { RendererCommand } from "../../../packages/contracts/src/contracts.ts";
import { SettingSelect } from "./SettingSelect.tsx";
import {
  useAppClient,
  useStudioRuntime,
  useUIPreferences,
} from "./runtime.tsx";
import { useT, useLocale } from "./localization.tsx";
import { DesignIcon } from "./DesignIcon.tsx";
import { awakenMark } from "./awaken-mark.ts";
import { AwakenLive, type LiveView } from "./awaken-live.ts";
import { LiveError, LiveRTC } from "./awaken-rtc.ts";
import { notices, connecting } from "./awaken-copy.ts";
import {
  DesktopPermissionButton,
  useDesktopCommand,
  permissionState,
} from "./desktop-permissions.tsx";
import "./awaken.css";

// Keep the two open tips of the brand mark legible at navigation sizes.
export function AwakenNavIcon() {
  return (
    <svg
      className="awaken-nav"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M15.3 5.9C10.3 3.8 4.5 7.1 2 12l3.9 2M8.7 18.1C13.7 20.2 19.5 16.9 22 12l-3.9-2" />
      <circle cx="12" cy="12" r="3.2" />
    </svg>
  );
}
const mark = awakenMark();
function AwakenEye() {
  return (
    <svg
      aria-hidden="true"
      className="awaken-eye"
      viewBox="0 0 100 100"
      fill="currentColor"
    >
      <path d={mark.rim} />
      <path fillRule="evenodd" d={mark.core} />
    </svg>
  );
}
import { createPortal } from "react-dom";
import { previewOverlay } from "./awaken-overlay.ts";

interface Setup {
  host: AwakenHost;
  recording: boolean;
  computer?: ComputerUseView;
  command: (c: RendererCommand) => Promise<unknown>;
}
interface Props extends Setup {
  device: string;
  draftKey: string;
  onSettings(): void;
  insert(value: string): boolean;
  onChange(live: AwakenLive | null): void;
}
const small = "ui-button ui-button--outline ui-button--small";
function useReady({ host, computer, command }: Setup, enabled: boolean) {
  const [configured, key] = useState<boolean>();
  const [mic, microphone] = useState<boolean>();
  const [error, fail] = useState<AwakenFailure>();
  const [asking, ask] = useState(false);
  const [revision, refresh] = useState(0);
  const send = useRef(command);
  send.current = command;
  useEffect(() => {
    if (!enabled) {
      key(undefined);
      microphone(undefined);
      return;
    }
    let disposed = false;
    let check = 0;
    function sync() {
      const n = ++check;
      void send
        .current({ type: "computer.permissions.refresh" })
        .catch(() => {});
      void Promise.all([
        host.command({ type: "status" }),
        host.command({ type: "microphone" }),
      ])
        .then(([k, m]) => {
          if (disposed || n !== check) return;
          key(k.ok && !!k.configured);
          microphone(m.ok && !!m.microphone);
          fail(!k.ok ? k.error : !m.ok ? m.error : undefined);
        })
        .catch(() => {
          if (!disposed) fail("connection");
        });
    }
    sync();
    window.addEventListener("focus", sync);
    return () => {
      disposed = true;
      window.removeEventListener("focus", sync);
    };
  }, [enabled, host, revision]);
  async function authorize() {
    ask(true);
    try {
      const r = await host.command({ type: "microphone", request: true });
      if (r.ok) microphone(!!r.microphone);
      else fail(r.error);
    } catch {
      fail("microphone");
    } finally {
      ask(false);
    }
  }
  const permissions = computer?.permissions;
  return {
    configured,
    key,
    mic,
    asking,
    authorize,
    error,
    refresh: () => refresh((v) => v + 1),
    ready: !!(
      configured &&
      mic &&
      permissions?.screen === "granted" &&
      permissions?.input === "granted" &&
      !computer?.screenLocked &&
      !computer?.askingPermission &&
      !asking
    ),
  };
}
function Status({ ok }: { ok?: boolean }) {
  const zh = useLocale() === "zh-CN";
  return (
    <span className="aw-status" data-ok={!!ok}>
      {ok ? (
        <>
          <DesignIcon name="check" />
          {zh ? "已就绪" : "Ready"}
        </>
      ) : ok === false ? (
        zh ? (
          "不可用"
        ) : (
          "Unavailable"
        )
      ) : zh ? (
        "检查中…"
      ) : (
        "Checking…"
      )}
    </span>
  );
}
function Permissions({
  setup,
  data,
  disabled,
  panel = false,
}: {
  setup: Setup;
  data: ReturnType<typeof useReady>;
  disabled: boolean;
  panel?: boolean;
}) {
  const { computer: view, command } = setup;
  const tr = useT(),
    zh = useLocale() === "zh-CN";
  const { pending, error, send } = useDesktopCommand(command, view);
  return (
    <>
      <div className="aw-check">
        <span>{zh ? "麦克风" : "Microphone"}</span>
        {data.mic === false ? (
          <button
            className={small}
            disabled={disabled || data.asking}
            onClick={() => void data.authorize()}
          >
            {zh ? "开启" : "Enable"}
          </button>
        ) : panel ? (
          <Status ok={data.mic} />
        ) : (
          <div
            className="computer-permission-state"
            data-state={data.mic ? "granted" : "checking"}
          >
            <span>
              {tr(permissionState[data.mic ? "granted" : "checking"])}
            </span>
          </div>
        )}
      </div>
      {(["screen", "input"] as const).map((k) => {
        const status = view?.permissions[k];
        const name =
          view?.platform === "win32"
            ? k === "screen"
              ? "窗口捕获"
              : "鼠标和键盘"
            : k === "screen"
              ? "屏幕录制"
              : "辅助功能";
        return (
          <div className="aw-check" key={k}>
            <span>{tr(name)}</span>
            {view && status === "required" && view.platform === "darwin" ? (
              <DesktopPermissionButton
                view={view}
                permission={k}
                pending={pending || disabled}
                send={send}
                className={small}
              />
            ) : !panel ? (
              <div
                className="computer-permission-state"
                data-state={status ?? "checking"}
                aria-live="polite"
              >
                <span>
                  {tr(
                    view?.platform === "win32" && status === "granted"
                      ? "可用"
                      : permissionState[status ?? "checking"],
                  )}
                </span>
              </div>
            ) : status && status !== "granted" ? (
              <span className="aw-status">{tr(permissionState[status])}</span>
            ) : (
              <Status ok={status === "granted" ? true : undefined} />
            )}
          </div>
        );
      })}
      {error && (
        <p className="aw-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

const preferenceKey = "selfme.awaken.preferences.v1";
function readPreferences(
  ui: ReturnType<typeof useUIPreferences>,
): AwakenPreferences {
  const result = awakenPreferences.safeParse(ui.read(preferenceKey, null));
  return result.success ? result.data : { speed: "balanced", guidance: "" };
}
const shortcutKey = "selfme.awaken.shortcut.v1";
function shortcutChoice(ui: ReturnType<typeof useUIPreferences>) {
  const value = awakenShortcutChoice.safeParse(ui.read(shortcutKey, "off"));
  return value.success ? value.data : "off";
}
function AwakenShortcutRow({ zh, host }: { zh: boolean; host: AwakenHost }) {
  const ui = useUIPreferences();
  const [choice, selected] = useState(() => shortcutChoice(ui));
  const [failed, conflict] = useState(false);
  const [pending, wait] = useState(false);
  // Also report a collision if another application took the shortcut between launches.
  useEffect(() => {
    let alive = true;
    const value = shortcutChoice(ui);
    if (value !== "off") {
      void host.command({ type: "shortcut", choice: value }).then(
        (r) => {
          if (alive) conflict(!r.ok);
        },
        () => {
          if (alive) conflict(true);
        },
      );
    }
    return () => {
      alive = false;
    };
  }, [host, ui]);
  async function configure(next: AwakenShortcutChoice) {
    wait(true);
    try {
      const result = await host.command({ type: "shortcut", choice: next });
      conflict(!result.ok);
      if (result.ok) {
        ui.write(shortcutKey, next);
        selected(next);
      }
    } catch {
      conflict(true);
    } finally {
      wait(false);
    }
  }
  const title = zh ? "觉醒快捷键" : "Awaken shortcut";
  return (
    <div className="ui-setting-row">
      <div>
        <span className="ui-setting-title">{title}</span>
        <p className="ui-hint">
          {zh
            ? "打开启动面板，或结束正在运行的觉醒。"
            : "Open the start panel or end an active session."}
        </p>
        {failed && (
          <p role="alert" className="aw-error">
            {zh
              ? "快捷键不可用，请换一个。"
              : "Shortcut unavailable. Choose another."}
          </p>
        )}
      </div>
      <SettingSelect
        label={title}
        disabled={pending}
        value={choice}
        options={[
          { value: "off", label: zh ? "关闭" : "Off" },
          {
            value: "space",
            label: zh ? "Ctrl+Shift+空格" : "Ctrl+Shift+Space",
          },
          { value: "f8", label: "Ctrl+Shift+F8" },
        ]}
        onSelect={(value) => void configure(awakenShortcutChoice.parse(value))}
      />
    </div>
  );
}
function AwakenOptions({ zh, host }: { zh: boolean; host: AwakenHost }) {
  const ui = useUIPreferences();
  const [options, update] = useState(() => readPreferences(ui));
  const change = (delta: Partial<AwakenPreferences>) => {
    const value = { ...options, ...delta };
    update(value);
    ui.write(preferenceKey, value);
  };
  const id = useId();
  return (
    <div className="ui-group aw-options">
      <div className="ui-setting-row">
        <div>
          <span className="ui-setting-title">
            {zh ? "操作速度" : "Action speed"}
          </span>
          <p className="ui-hint">
            {zh
              ? "调整指针移动和操作间的停顿。"
              : "Adjust pointer movement and pauses between actions."}
          </p>
        </div>
        <SettingSelect
          label={zh ? "操作速度" : "Action speed"}
          value={options.speed}
          options={[
            { value: "deliberate", label: zh ? "慢速" : "Deliberate" },
            { value: "balanced", label: zh ? "均衡" : "Balanced" },
            { value: "fast", label: zh ? "快速" : "Fast" },
          ]}
          onSelect={(value) =>
            change({ speed: value as AwakenPreferences["speed"] })
          }
        />
      </div>
      <AwakenShortcutRow zh={zh} host={host} />
      <div className="ui-setting-row aw-guidance">
        <div>
          <label htmlFor={id} className="ui-setting-title">
            {zh ? "个人偏好" : "Personal preferences"}
          </label>
          <p className="ui-hint">
            {zh
              ? "仅用于觉醒，会随请求发送给 OpenAI。请勿填写敏感信息。"
              : "Applies to Awaken only. Sent to OpenAI with requests. Leave out sensitive information."}
          </p>
          <textarea
            id={id}
            rows={2}
            maxLength={600}
            placeholder={
              zh
                ? "例如，教我操作时，一次只说一步。"
                : "For example, guide me one step at a time."
            }
            value={options.guidance}
            onChange={(e) => change({ guidance: e.target.value })}
          />
        </div>
      </div>
    </div>
  );
}
export function AwakenSettings(props: Setup) {
  const { host } = props,
    locale = useLocale(),
    zh = locale === "zh-CN";
  const { awakenTransport } = useStudioRuntime(),
    api = useAppClient();
  const data = useReady(props, true);
  const [key, setKey] = useState(""),
    [replace, edit] = useState(false),
    [visible, show] = useState(false),
    [confirm, remove] = useState(false);
  const [error, fail] = useState<AwakenFailure>(),
    [verified, verify] = useState(false),
    [busy, wait] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      active.current?.abort();
    },
    [],
  );
  const entering = !data.configured || replace;
  const disabled = busy || props.recording || data.configured === undefined;
  const issue = error ?? data.error;
  function clear() {
    edit(false);
    show(false);
    setKey("");
    remove(false);
    fail(undefined);
  }
  async function save() {
    if (disabled || active.current) return;
    const candidate = entering ? key.trim() : undefined;
    if (entering && !awakenKey.safeParse(candidate).success) {
      fail("invalid");
      return;
    }
    const abort = (active.current = new AbortController());
    const id = crypto.randomUUID(),
      link = awakenTransport?.() ?? new LiveRTC();
    let failure: AwakenFailure = "timeout";
    const cancel = () => {
      link.close();
      void host.command({ type: "stop", id }).catch(() => {});
    };
    const timer = setTimeout(() => abort.abort(), 45000);
    abort.signal.addEventListener("abort", cancel, { once: true });
    wait(true);
    verify(false);
    fail(undefined);
    show(false);
    try {
      const start = await host.command({ type: "begin", mode: "probe", id });
      if (!start.ok) throw new LiveError(start.error);
      if (abort.signal.aborted) throw new LiveError(failure);
      await link.start({
        host,
        id,
        locale,
        probe: true,
        key: candidate,
        device: "",
        signal: abort.signal,
        event() {},
        levels() {},
        failed(reason) {
          failure = reason;
          abort.abort();
        },
      });
      if (abort.signal.aborted) throw new LiveError(failure);
      const result = await host.command({ type: "ready", id });
      if (!result.ok) throw new LiveError(result.error);
      data.key(true);
      clear();
      verify(true);
    } catch (e) {
      fail(
        abort.signal.aborted
          ? failure
          : e instanceof LiveError
            ? e.code
            : "connection",
      );
    } finally {
      clearTimeout(timer);
      if (!abort.signal.aborted) cancel();
      active.current = null;
      wait(false);
    }
  }
  async function forget() {
    wait(true);
    fail(undefined);
    try {
      const result = await host.command({ type: "remove" });
      if (!result.ok) throw new LiveError(result.error);
      data.key(false);
      clear();
      verify(false);
    } catch (e) {
      fail(e instanceof LiveError ? e.code : "storage");
    } finally {
      wait(false);
    }
  }
  function external(url: string) {
    void api.openExternal(url).catch(() => fail("network"));
  }
  return (
    <section className="settings-group aw-settings">
      <div className="ui-group">
        <div className="aw-key">
          <div className="aw-check">
            <strong className="ui-setting-title">
              {zh ? "OpenAI API 密钥" : "OpenAI API key"}
            </strong>
            {verified && (
              <span role="status" className="aw-status" data-ok="true">
                <DesignIcon name="check" />
                {zh ? "连接成功" : "Connected"}
              </span>
            )}
          </div>
          <p className="ui-hint">
            {zh
              ? "觉醒使用 OpenAI 的实时语音和视觉模型，按 API 用量单独计费。实时连接至少计费 15 秒，测试也会产生费用。"
              : "Awaken uses OpenAI’s Live and vision models, billed separately from ChatGPT. Live connections have a 15-second minimum charge, including tests."}
          </p>
          {data.configured !== undefined &&
            (entering ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void save();
                }}
              >
                <div className="aw-key-input">
                  <input
                    type={visible ? "text" : "password"}
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={1024}
                    aria-label="OpenAI API key"
                    placeholder="sk-…"
                    disabled={disabled}
                    value={key}
                    onChange={(e) => {
                      setKey(e.target.value);
                      fail(undefined);
                    }}
                  />
                  <button
                    className="icon-button"
                    type="button"
                    disabled={disabled}
                    onClick={() => show(!visible)}
                    aria-label={
                      visible
                        ? zh
                          ? "隐藏密钥"
                          : "Hide key"
                        : zh
                          ? "显示密钥"
                          : "Show key"
                    }
                  >
                    <DesignIcon name={visible ? "eye-off" : "eye"} />
                  </button>
                </div>
                {replace && (
                  <button
                    type="button"
                    className="aw-link"
                    disabled={disabled}
                    onClick={clear}
                  >
                    {zh ? "取消" : "Cancel"}
                  </button>
                )}
                <button
                  className="ui-button ui-button--primary ui-button--small"
                  disabled={disabled || !key.trim()}
                >
                  {busy
                    ? zh
                      ? "连接中…"
                      : "Connecting…"
                    : zh
                      ? "验证并保存"
                      : "Test & save"}
                </button>
              </form>
            ) : (
              <div className="aw-saved">
                <DesignIcon name="lock" />
                <span>
                  {zh ? "已在本机加密保存" : "Encrypted on this device"}
                </span>
                {confirm ? (
                  <>
                    <button
                      className="aw-link"
                      disabled={disabled}
                      onClick={clear}
                    >
                      {zh ? "取消" : "Cancel"}
                    </button>
                    <button
                      className={small}
                      disabled={disabled}
                      onClick={() => void forget()}
                    >
                      {zh ? "确认移除" : "Remove key"}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      className="aw-link"
                      disabled={disabled}
                      onClick={() => {
                        edit(true);
                        verify(false);
                        fail(undefined);
                      }}
                    >
                      {zh ? "更换" : "Replace"}
                    </button>
                    <button
                      className="aw-link"
                      disabled={disabled}
                      onClick={() => remove(true)}
                    >
                      {zh ? "移除" : "Remove"}
                    </button>
                    <button
                      className={small}
                      disabled={disabled}
                      onClick={() => void save()}
                    >
                      {busy
                        ? zh
                          ? "连接中…"
                          : "Connecting…"
                        : zh
                          ? "测试连接"
                          : "Test connection"}
                    </button>
                  </>
                )}
              </div>
            ))}
          {issue && (
            <p className="aw-error" role="alert">
              {notices[issue][zh ? 0 : 1]}
            </p>
          )}
          <div className="aw-links">
            <button
              className="aw-link"
              onClick={() => external("https://platform.openai.com/api-keys")}
            >
              {zh ? "创建 API 密钥" : "Create API key"}
              <DesignIcon name="external" />
            </button>
            <button
              className="aw-link"
              onClick={() =>
                external(
                  "https://platform.openai.com/settings/organization/billing/overview",
                )
              }
            >
              {zh ? "查看 API 额度" : "Check API balance"}
              <DesignIcon name="external" />
            </button>
          </div>
        </div>
      </div>
      <AwakenOptions zh={zh} host={host} />
      <div className="ui-group aw-perms">
        <Permissions setup={props} data={data} disabled={busy} />
      </div>
    </section>
  );
}

export function Awaken(props: Props) {
  const { host, computer } = props,
    locale = useLocale(),
    zh = locale === "zh-CN";
  const title = zh ? "觉醒" : "Awaken";
  const { awakenTransport } = useStudioRuntime();
  const [open, toggle] = useState(false),
    [failure, fail] = useState<AwakenFailure>(),
    [view, render] = useState<LiveView>();
  const holder = useRef<HTMLDivElement>(null),
    panel = useRef<HTMLDivElement>(null),
    simulation = useRef<HTMLDivElement>(null);
  const call = useRef<AwakenLive | null>(null),
    owner = useRef(props);
  owner.current = props;
  const live = call.current,
    started = !!view?.started,
    panelId = useId();
  const data = useReady(props, open && !started);
  const ui = useUIPreferences();
  useEffect(() => {
    const choice = shortcutChoice(ui);
    if (choice !== "off")
      void host.command({ type: "shortcut", choice }).catch(() => {});
    return host.subscribe(({ signal }) => {
      if (
        signal !== "shortcut" ||
        call.current ||
        document.querySelector("dialog[open]")
      )
        return;
      fail(undefined);
      toggle((previous) => !previous);
    });
  }, [host, ui]);
  const issue = failure ?? data.error;
  const busy = props.recording || !!computer?.session;
  useEffect(
    () => () => {
      const s = call.current;
      call.current = null;
      s?.end();
    },
    [host],
  );
  useLayoutEffect(() => {
    live?.conversationChanged();
  }, [props.draftKey, live]);
  useLayoutEffect(() => {
    if (awakenTransport && live && started && simulation.current)
      return previewOverlay(simulation.current, live, zh);
  }, [live, started, zh, awakenTransport]);
  useEffect(() => {
    if (!open) return;
    panel.current?.focus({ preventScroll: true });
    const outside = (e: PointerEvent) => {
      if (
        !call.current &&
        !document.querySelector("dialog[open]") &&
        !holder.current?.contains(e.target as Node)
      )
        toggle(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) {
        e.stopPropagation();
        if (call.current) call.current.end();
        toggle(false);
      }
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", esc, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", esc, true);
    };
  }, [open]);
  function start() {
    if (call.current || busy || !data.ready) return;
    fail(undefined);
    const session = new AwakenLive(host, awakenTransport?.() ?? new LiveRTC(), {
      destination: () => owner.current.draftKey,
      insert: (text) => owner.current.insert(text),
      reveal: () => {},
      render(next) {
        if (session !== call.current) return;
        render(next);
        if (next.started) toggle(false);
      },
      ended(reason) {
        if (session !== call.current) return;
        call.current = null;
        owner.current.onChange(null);
        render(undefined);
        fail(reason);
        toggle(!!reason);
        data.refresh();
      },
    });
    call.current = session;
    props.onChange(session);
    void session.start(
      locale,
      props.device,
      undefined,
      true,
      readPreferences(ui),
    );
  }
  function settings() {
    toggle(false);
    props.onSettings();
  }
  return (
    <div className="rail-awaken-slot" ref={holder}>
      <button
        type="button"
        className="icon-button rail-item awaken-trigger"
        aria-label={title}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-haspopup="dialog"
        data-tooltip={open ? undefined : title}
        data-tooltip-side="right"
        data-live={!!live}
        onClick={() => (live ? live.end() : toggle(!open))}
      >
        <AwakenNavIcon />
      </button>
      {open && (
        <div
          className="awaken-panel"
          ref={panel}
          id={panelId}
          role="dialog"
          aria-label={title + " Beta"}
          tabIndex={-1}
        >
          <header>
            <AwakenEye />
            <strong>{title}</strong>
            <span className="awaken-beta">Beta</span>
            <button
              className="icon-button"
              aria-label={zh ? "觉醒设置" : "Awaken settings"}
              disabled={!!live}
              onClick={settings}
            >
              <DesignIcon name="settings" />
            </button>
          </header>
          <div className="aw-checks">
            <div className="aw-check">
              <span>OpenAI API</span>
              {data.configured === false ? (
                <button className={small} onClick={settings}>
                  {zh ? "前往设置" : "Set up"}
                </button>
              ) : (
                <Status ok={data.configured} />
              )}
            </div>
            <Permissions setup={props} data={data} panel disabled={!!live} />
          </div>
          <p>
            {zh
              ? "觉醒会跟随当前窗口，在你切换屏幕时一起移动。开启后，语音、文字和图标所在的整块屏幕会发送给 OpenAI。请先收起敏感内容。API 单独计费。"
              : "Awaken follows the active window across displays. Your voice, text and the entire display with the Awaken icon go to OpenAI. Hide sensitive content first. API charges apply."}
          </p>
          {(issue || busy) && (
            <p className="aw-error" role="alert">
              {busy
                ? zh
                  ? "请先结束正在进行的语音输入或电脑操作。"
                  : "Finish Voice Input or Computer Use first."
                : notices[issue!][zh ? 0 : 1]}
            </p>
          )}
          <button
            className="ui-button ui-button--primary awaken-start"
            disabled={!live && (!data.ready || busy)}
            onClick={() => (live ? live.end() : start())}
          >
            {live
              ? connecting[view?.progress ?? "network"][zh ? 0 : 1] +
                (zh ? " · 取消" : " · Cancel")
              : zh
                ? "开启觉醒"
                : "Start Awaken"}
          </button>
        </div>
      )}
      {awakenTransport &&
        started &&
        createPortal(
          <div ref={simulation} className="aw-simulation" />,
          document.body,
        )}
    </div>
  );
}
