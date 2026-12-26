import { ErrorNotice } from "./ErrorNotice.tsx";
import { useLocale, useT } from "./localization.tsx";
import {
  isAgentToolId,
  agentToolName,
} from "../../../packages/contracts/src/ui-services.ts";
import { BrowserSettings } from "./BrowserUI.tsx";
import { BackupSettings } from "./BackupSettings.tsx";
import { ComputerSettings } from "./ComputerUse.tsx";
import { SettingSelect } from "./SettingSelect.tsx";
import { SoftwareUpdates } from "./SoftwareUpdates.tsx";
import { ToolModelCatalog } from "./ToolModelCatalog.tsx";
import {
  ToolPackageControls,
  toolPackageBusy,
} from "./ToolPackageControls.tsx";
import { DreamPreference } from "./MemoryDream.tsx";
import { PersonalMemorySettings } from "./PersonalMemorySettings.tsx";
import { RoleSettings } from "./RoleSettings.tsx";
import type { AgentToolId } from "../../../packages/contracts/src/ui-services.ts";
import { useAppClient } from "./runtime.tsx";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import type {
  ToolStatus,
  Snapshot,
  RendererCommand,
  CommandResult,
} from "../../../packages/contracts/src/contracts.ts";
import { DesignIcon, type DesignIconName } from "./DesignIcon.tsx";
import { APP_AI_TOOLS, type AppAIToolId } from "./tool-catalog.ts";
import { VoiceInputSettings } from "./VoiceInput.tsx";
import { AwakenSettings } from "./Awaken.tsx";
import type { VoiceInputController } from "./useVoiceInput.ts";
import "./settings-page.css";

export type SettingsSection =
  "general" | "tools" | "browser" | "desktop" | "awaken" | "updates";
export type AppAppearance = "system" | "light" | "dark";
export type AppLanguage = "system" | "zh-CN" | "en";
export interface SettingsPageProps {
  section: SettingsSection;
  theme: AppAppearance;
  language?: AppLanguage;
  languagePending?: boolean;
  onThemeChange: (value: AppAppearance) => void;
  onLanguageChange?: (value: AppLanguage) => void;
  tool: ToolStatus;
  tools?: Snapshot["tools"];
  agentRoles?: Snapshot["agentRoles"];
  initialAssistantFocus?: boolean;
  currentDefaultTool?: AgentToolId;
  toolConfigurations?: Snapshot["toolSettings"];
  onRoleCommand?: (command: RendererCommand) => Promise<unknown>;
  personalMemory?: Snapshot["personalMemory"];
  onPersonalMemoryCommand?: (command: RendererCommand) => Promise<unknown>;
  memoryDream?: Snapshot["memoryDream"];
  voice?: VoiceInputController;

  awakenActive?: boolean;
  browser?: Snapshot["browser"];
  computerUse?: Snapshot["computerUse"];
  onBrowserCommand?: (
    command: RendererCommand,
  ) => Promise<CommandResult | null | undefined>;
  onComputerCommand?: (command: RendererCommand) => Promise<unknown>;
  busy?: boolean;
  version: string;
  onDetectCodex: () => void | Promise<void>;
  onChooseExecutable?: () => Promise<string | null>;
  onUnavailable: (feature: string) => void;
}
function segmentKeys(
  event: KeyboardEvent<HTMLDivElement>,
  choose: (value: string) => void,
) {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>("button"),
    ),
    index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? buttons.length - 1
        : (index + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) %
          buttons.length;
  const button = buttons[next];
  if (button) {
    choose(button.dataset.value!);
    button.focus({ preventScroll: true });
  }
}
function ToolMark({ icon }: { icon: string }) {
  return (
    <span className="cli-tool-mark">
      <img src={icon} width="32" height="32" alt="" draggable={false} />
    </span>
  );
}

function TaskPreference({
  setting,
  label,
  hint,
}: {
  setting: "keepDisplayAwake" | "continueTasksWhenLocked" | "completionSound";
  label: string;
  hint?: string;
}) {
  const preferences = useAppClient().preferences;
  const tr = useT();
  const id = useId();
  const [view, setView] = useState(() => preferences?.read());
  const [pending, setPending] = useState(false);
  const saving = useRef(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!preferences) return;
    setView(preferences.read());
    return preferences.onChange(setView);
  }, [preferences]);

  async function toggle() {
    const current = preferences?.read();
    if (!preferences || !current || current.revision < 0 || saving.current)
      return;
    saving.current = true;
    setPending(true);
    setError("");
    try {
      const change = {
        keepDisplayAwake: preferences.setKeepDisplayAwake,
        continueTasksWhenLocked: preferences.setContinueTasksWhenLocked,
        completionSound: preferences.setCompletionSound,
      }[setting];
      const reply = await change(!current[setting]);
      if (!reply.ok) setError(reply.error);
    } catch {
      setError("暂时未能保存，请重试。");
    } finally {
      saving.current = false;
      setPending(false);
    }
  }

  if (!view || !preferences) return null;
  return (
    <div className="ui-setting-row">
      <div>
        <span className="ui-setting-title" id={`${id}-label`}>
          {tr(label)}
        </span>
        {hint && (
          <p className="ui-hint" id={`${id}-hint`}>
            {tr(hint)}
          </p>
        )}
        {error && (
          <ErrorNotice
            error={error}
            className="ui-hint ui-setting-error"
            role="alert"
          />
        )}
      </div>
      <button
        type="button"
        className="ui-switch"
        role="switch"
        aria-labelledby={`${id}-label`}
        aria-describedby={hint ? `${id}-hint` : undefined}
        aria-checked={view[setting]}
        aria-disabled={pending || view.revision < 0 || undefined}
        aria-busy={pending || undefined}
        onClick={() => void toggle()}
      />
    </div>
  );
}

export function SettingsPage({
  section,
  theme,
  language = "system",
  languagePending = false,
  onThemeChange,
  onLanguageChange,
  tool,
  tools,
  agentRoles,
  initialAssistantFocus = false,
  currentDefaultTool = "codex",
  toolConfigurations,
  onRoleCommand,
  memoryDream,
  personalMemory,
  onPersonalMemoryCommand,
  voice,

  awakenActive,
  browser,
  computerUse,
  onBrowserCommand,
  onComputerCommand,
  busy = false,
  version,
  onDetectCodex,
  onChooseExecutable,
  onUnavailable,
}: SettingsPageProps) {
  const tr = useT();
  const { toolSettings, awaken } = useAppClient();
  const languageId = useLocale();
  const [settingsRevision, refreshSettings] = useState(0);
  useEffect(
    () => toolSettings?.onChange(() => refreshSettings((v) => v + 1)),
    [toolSettings],
  );
  void settingsRevision;
  function toolState(id: string) {
    const actual = isAgentToolId(id)
      ? (tools?.[id] ??
        (tool.name === agentToolName(isAgentToolId(id) ? id : undefined)
          ? tool
          : undefined))
      : undefined;
    const configured = toolSettings?.read(id);
    if (actual?.status === "connecting") return "检测中";
    if (actual?.status === "unavailable" && configured?.status === "ready")
      return actual.error?.includes("未找到") ? "未找到" : "检测失败";
    if (configured?.needsSetup && configured.path && configured.version)
      return "已安装，待配置";
    return configured
      ? {
          ready: "可用",
          checking: "检测中",
          missing: "未找到",
          failed: "检测失败",
          planned: "计划支持",
          unconfigured: "未配置",
        }[configured.status]
      : actual?.status === "ready"
        ? "可用"
        : id === "codex"
          ? actualStatus
          : "未配置";
  }

  const [editing, setEditing] = useState<AppAIToolId | null>(null),
    [mode, setMode] = useState<"auto" | "manual">("auto"),
    [paths, setPaths] = useState<Partial<Record<AppAIToolId, string>>>({}),
    [detecting, setDetecting] = useState(false),
    [inputError, setInputError] = useState(""),
    [terminalOpening, setTerminalOpening] = useState(false),
    [terminalError, setTerminalError] = useState("");
  const rows = useRef(new Map<string, HTMLButtonElement>()),
    selection = useRef(0),
    heading = useRef<HTMLHeadingElement>(null),
    needHeadingFocus = useRef(false),
    pathId = useId();
  const current = APP_AI_TOOLS.find((item) => item.id === editing);
  const configuration = editing ? toolSettings?.read(editing) : undefined;
  const nativeTool =
    current && isAgentToolId(current.id)
      ? (tools?.[current.id] ?? (tool.name === current.name ? tool : undefined))
      : undefined;
  const isCodex = current?.id === "codex",
    checking =
      detecting ||
      nativeTool?.status === "connecting" ||
      configuration?.status === "checking";
  const maintaining = toolPackageBusy(configuration?.package);
  const actualStatus =
    tool.status === "ready"
      ? "可用"
      : tool.status === "connecting"
        ? "检测中"
        : tool.error?.includes("未找到")
          ? "未找到"
          : "检测失败";
  const pathValue = editing
    ? (paths[editing] ?? configuration?.path ?? nativeTool?.path ?? "")
    : "";
  const status =
    current && (mode === "auto" || pathValue.trim() === configuration?.path)
      ? toolState(current.id)
      : "未配置";
  const showTerminal =
    !!toolSettings?.openTerminal &&
    !!configuration?.version &&
    !!configuration.path &&
    (configuration.status === "ready" ||
      configuration.status === "failed" ||
      configuration.status === "checking");
  const terminalMatchesPath =
    mode === "auto"
      ? configuration?.mode !== "manual"
      : pathValue.trim() === configuration?.path;
  const setupInTerminal =
    showTerminal && terminalMatchesPath && status === "已安装，待配置";
  const feedbackError =
    setupInTerminal && inputError === configuration?.error ? "" : inputError;
  function badgeStyle(toolStatus: ReturnType<typeof toolState>) {
    switch (toolStatus) {
      case "可用":
        return "completed";
      case "检测中":
        return "running";
      case "未找到":
      case "已安装，待配置":
        return "waiting";
      case "检测失败":
        return "failed";
    }
  }
  useLayoutEffect(() => {
    if (needHeadingFocus.current) {
      needHeadingFocus.current = false;
      heading.current?.focus({ preventScroll: true });
    }
  }, [editing]);
  function openTool(id: AppAIToolId) {
    selection.current++;
    setDetecting(false);
    setTerminalOpening(false);
    setTerminalError("");
    setMode(toolSettings?.read(id).mode ?? "auto");
    setInputError("");
    needHeadingFocus.current = true;
    setEditing(id);
  }
  function back() {
    selection.current++;
    setDetecting(false);
    setTerminalOpening(false);
    setTerminalError("");
    const previous = editing;
    setEditing(null);
    setInputError("");
    requestAnimationFrame(() => {
      if (previous) rows.current.get(previous)?.focus({ preventScroll: true });
    });
  }
  async function detect() {
    if (!current || checking || maintaining || terminalOpening || busy) return;
    const owner = selection.current;
    setInputError("");
    setTerminalError("");
    if (toolSettings) {
      setDetecting(true);
      try {
        if (
          mode === "manual" &&
          (!/^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/.test(
            pathValue.trim(),
          ) ||
            /[\u0000-\u001f\u007f-\u009f]/.test(pathValue))
        ) {
          setInputError("请输入可执行文件的绝对路径。");
          return;
        }
        const result = await toolSettings.detect(
          current.id,
          mode === "manual" ? pathValue.trim() : undefined,
        );
        if (selection.current !== owner) return;
        if (!result.ok) setInputError(result.error);
        else if (mode === "manual")
          setPaths((previous) => ({
            ...previous,
            [current.id]: toolSettings.read(current.id).path,
          }));
      } finally {
        if (selection.current === owner) setDetecting(false);
      }
      return;
    }
    if (mode === "manual") {
      if (
        !/^(?:\/|[a-zA-Z]:[\\/]|\\\\[^\\]+\\[^\\]+)/.test(pathValue.trim()) ||
        /[\u0000-\u001f\u007f-\u009f]/.test(pathValue)
      ) {
        setInputError("请输入可执行文件的绝对路径。");
        return;
      }
      onUnavailable(`${current.name} 指定路径检测`);
      return;
    }
    if (!isCodex) {
      onUnavailable(`${current.name} 接入`);
      return;
    }
    setDetecting(true);
    try {
      await onDetectCodex();
    } catch (error) {
      setInputError(error instanceof Error ? error.message : String(error));
    } finally {
      setDetecting(false);
    }
  }
  async function openTerminal() {
    if (
      !current ||
      !isAgentToolId(current.id) ||
      !toolSettings?.openTerminal ||
      !showTerminal ||
      !terminalMatchesPath ||
      terminalOpening ||
      busy ||
      checking ||
      maintaining
    )
      return;
    const owner = selection.current;
    setTerminalOpening(true);
    setTerminalError("");
    try {
      const result = await toolSettings.openTerminal(current.id);
      if (selection.current === owner && !result.ok)
        setTerminalError(result.error);
    } catch {
      if (selection.current === owner)
        setTerminalError("未能打开终端，请重试。");
    } finally {
      if (selection.current === owner) setTerminalOpening(false);
    }
  }
  async function chooseExecutable() {
    if (!editing) return;
    if (!onChooseExecutable) return onUnavailable("选择可执行文件");
    try {
      const selected = await onChooseExecutable();
      if (selected) {
        setPaths((previous) => ({ ...previous, [editing]: selected }));
        setInputError("");
      }
    } catch (error) {
      setInputError(error instanceof Error ? error.message : String(error));
    }
  }
  const title =
    section === "general"
      ? "通用"
      : section === "tools"
        ? "AI 工具"
        : section === "browser"
          ? "浏览器"
          : section === "desktop"
            ? "电脑操作"
            : section === "awaken"
              ? languageId === "zh-CN"
                ? "觉醒"
                : "Awaken"
              : "软件更新";
  return (
    <section
      className="settings-page app-settings-page"
      aria-label={tr("设置")}
    >
      <header className="settings-header">
        <h1>{tr(title)}</h1>
      </header>
      {section === "general" && (
        <section className="settings-group" aria-label={tr("通用设置")}>
          <div className="ui-group">
            <div className="ui-setting-row">
              <div>
                <span className="ui-setting-title">{tr("语言")}</span>
                <p className="ui-hint">{tr("应用界面的显示语言")}</p>
              </div>
              <SettingSelect
                disabled={languagePending}
                label={tr("语言")}
                value={language}
                options={[
                  { value: "system", label: tr("跟随系统") },
                  { value: "zh-CN", label: tr("简体中文") },
                  { value: "en", label: "English" },
                ]}
                onSelect={(value) => {
                  if (value === language) return;
                  if (onLanguageChange) onLanguageChange(value as AppLanguage);
                  else onUnavailable("语言切换");
                }}
              />
            </div>
            <div className="ui-setting-row">
              <div>
                <span className="ui-setting-title">{tr("外观")}</span>
                <p className="ui-hint">{tr("应用界面的颜色主题")}</p>
              </div>
              <div
                className="ui-segmented ui-segmented--icons"
                role="group"
                aria-label={tr("外观")}
                onKeyDown={(event) =>
                  segmentKeys(event, (value) =>
                    onThemeChange(value as AppAppearance),
                  )
                }
              >
                {(
                  [
                    { value: "system", label: tr("跟随系统"), icon: "monitor" },
                    { value: "light", label: tr("浅色"), icon: "sun" },
                    { value: "dark", label: tr("深色"), icon: "moon" },
                  ] satisfies {
                    value: AppAppearance;
                    label: string;
                    icon: DesignIconName;
                  }[]
                ).map((item) => (
                  <button
                    type="button"
                    key={item.value}
                    data-value={item.value}
                    aria-pressed={theme === item.value}
                    tabIndex={theme === item.value ? 0 : -1}
                    onClick={() => onThemeChange(item.value)}
                  >
                    <DesignIcon name={item.icon} />
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>
            </div>
            {voice?.service && <VoiceInputSettings voice={voice} />}

            <TaskPreference
              setting="keepDisplayAwake"
              label="任务运行时保持亮屏"
              hint="没有任务运行时屏幕可正常熄灭。"
            />
            <TaskPreference
              setting="continueTasksWhenLocked"
              label="锁屏后继续任务"
              hint="正在运行的任务会在锁屏后继续。"
            />
            <TaskPreference
              setting="completionSound"
              label="任务完成提示音"
              hint="切到其他对话或应用后，任务完成时响一声。"
            />
            {personalMemory && onPersonalMemoryCommand && (
              <PersonalMemorySettings
                view={personalMemory}
                send={onPersonalMemoryCommand}
              />
            )}
            <DreamPreference
              view={memoryDream}
              includePersonal={personalMemory?.mode === "auto"}
            />
          </div>
          <BackupSettings />
        </section>
      )}
      {section === "browser" && (
        <BrowserSettings
          view={browser}
          disabled={busy}
          command={
            onBrowserCommand ??
            (async () => {
              onUnavailable("浏览器设置");
              return null;
            })
          }
        />
      )}
      {section === "awaken" && awaken && onComputerCommand && (
        <AwakenSettings
          host={awaken}
          command={onComputerCommand}
          computer={computerUse}
          recording={!!voice?.active || !!awakenActive}
        />
      )}
      {section === "desktop" && (
        <ComputerSettings
          view={computerUse}
          command={onComputerCommand ?? (async () => onUnavailable("电脑操作"))}
        />
      )}
      {section === "tools" && (
        <section
          className="developer-tools-list"
          aria-label={tr("本机 AI 工具")}
        >
          {!current && (
            <RoleSettings
              mode="assistant"
              roles={agentRoles}
              defaultTool={currentDefaultTool}
              tools={tools}
              toolSettings={toolConfigurations}
              disabled={busy}
              send={onRoleCommand}
              initialAssistantFocus={initialAssistantFocus}
            />
          )}
          {!current ? (
            <div>
              <p className="ui-hint developer-tools-intro">
                {tr("安装、更新和连接本机 AI 命令行工具。")}
              </p>
              <div
                className="ui-group developer-tool-directory"
                aria-label={tr("AI 工具列表")}
              >
                {APP_AI_TOOLS.map((entry) => (
                  <button
                    className="developer-tool-entry"
                    type="button"
                    key={entry.id}
                    onClick={() => openTool(entry.id)}
                    ref={(node) => {
                      if (node) rows.current.set(entry.id, node);
                      else rows.current.delete(entry.id);
                    }}
                    aria-label={tr(
                      "{0}，{1}，配置",
                      entry.name,
                      tr(toolState(entry.id)),
                    )}
                    aria-description={
                      toolSettings?.read(entry.id).package?.status ===
                      "available"
                        ? tr("有新版本")
                        : undefined
                    }
                  >
                    <ToolMark icon={entry.icon} />
                    <span className="developer-tool-entry-copy">
                      <span className="developer-tool-entry-name">
                        {entry.name}
                      </span>
                      <code className="developer-tool-entry-command">
                        {entry.command}
                      </code>
                    </span>
                    <span className="developer-tool-entry-tail">
                      {toolSettings?.read(entry.id).package?.status ===
                        "available" && (
                        <span className="developer-tool-update-indicator">
                          {tr("有新版本")}
                        </span>
                      )}
                      <span
                        className="ui-badge developer-tool-entry-status"
                        data-status={badgeStyle(toolState(entry.id))}
                      >
                        {tr(toolState(entry.id))}
                      </span>
                      <DesignIcon
                        name="chevron-right"
                        className="developer-tool-entry-chevron"
                      />
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="developer-tool-detail">
              <button
                type="button"
                className="ui-button ui-button--ghost developer-tool-back"
                onClick={back}
              >
                <DesignIcon name="arrow-left" />
                {tr("所有工具")}
              </button>
              <article
                className="ui-group developer-tool-card"
                data-state={
                  status === "检测失败"
                    ? "error"
                    : status === "未找到"
                      ? "missing"
                      : undefined
                }
                aria-busy={checking || maintaining}
              >
                <form
                  className="developer-tool-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void detect();
                  }}
                  noValidate
                >
                  <header className="developer-tool-header">
                    <div className="developer-tool-identity">
                      <ToolMark icon={current.icon} />
                      <div className="developer-tool-heading">
                        <h2
                          ref={heading}
                          tabIndex={-1}
                          title={current.officialName}
                        >
                          {current.name}
                        </h2>
                        <span className="developer-tool-command">
                          {tr("命令：")}
                          <code>{current.command}</code>
                        </span>
                      </div>
                    </div>
                    <div className="developer-tool-actions">
                      <span
                        className="ui-badge"
                        data-status={badgeStyle(status)}
                      >
                        {tr(status)}
                      </span>
                      <button
                        className="ui-button developer-tool-detect"
                        type="submit"
                        disabled={
                          busy ||
                          checking ||
                          maintaining ||
                          terminalOpening ||
                          configuration?.status === "planned"
                        }
                        aria-busy={checking}
                      >
                        {checking ? (
                          <span className="ui-spinner" aria-hidden="true" />
                        ) : (
                          <DesignIcon
                            name={
                              (configuration?.version || nativeTool?.version) &&
                              terminalMatchesPath
                                ? "refresh"
                                : "search"
                            }
                          />
                        )}
                        <span>
                          {checking
                            ? tr("检测中")
                            : (configuration?.version || nativeTool?.version) &&
                                terminalMatchesPath
                              ? tr("重新检测")
                              : tr("检测")}
                        </span>
                      </button>
                    </div>
                  </header>
                  <div className="developer-tool-fields">
                    <div className="developer-tool-row developer-tool-mode">
                      <span className="ui-label">{tr("安装位置")}</span>
                      <div
                        className="ui-segmented"
                        role="group"
                        aria-label={tr("{0} 安装位置", current.name)}
                        onKeyDown={(event) =>
                          segmentKeys(event, (value) => {
                            if (!checking && !maintaining) {
                              setMode(value as "auto" | "manual");
                              setInputError("");
                            }
                          })
                        }
                      >
                        {(
                          [
                            { value: "auto", label: tr("自动查找") },
                            { value: "manual", label: tr("指定路径") },
                          ] as const
                        ).map((item) => (
                          <button
                            key={item.value}
                            type="button"
                            data-value={item.value}
                            disabled={checking || maintaining}
                            aria-pressed={mode === item.value}
                            tabIndex={mode === item.value ? 0 : -1}
                            onClick={() => {
                              setMode(item.value);
                              setInputError("");
                            }}
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    {mode === "manual" ? (
                      <div className="developer-tool-row">
                        <label className="ui-label" htmlFor={pathId}>
                          {tr("可执行文件路径")}
                        </label>
                        <div className="ui-field-stack">
                          <div className="ui-input-action tool-path-input">
                            <input
                              className="ui-input developer-tool-path"
                              id={pathId}
                              value={pathValue}
                              title={pathValue}
                              onChange={(event) => {
                                const value = event.target.value;
                                setPaths((previous) => ({
                                  ...previous,
                                  [current.id]: value,
                                }));
                                setInputError("");
                              }}
                              placeholder={tr("输入可执行文件的绝对路径")}
                              autoComplete="off"
                              autoCapitalize="off"
                              spellCheck={false}
                              disabled={maintaining}
                              aria-invalid={!!feedbackError}
                              aria-describedby={
                                feedbackError ? `${pathId}-error` : undefined
                              }
                            />
                            <button
                              className="ui-icon-button"
                              type="button"
                              aria-label={tr("选择可执行文件")}
                              title={tr("选择可执行文件")}
                              disabled={maintaining}
                              onClick={() => void chooseExecutable()}
                            >
                              <DesignIcon name="folder-open" />
                            </button>
                          </div>
                          {feedbackError && (
                            <ErrorNotice
                              error={feedbackError}
                              className="ui-error"
                              id={`${pathId}-error`}
                              role="alert"
                            />
                          )}
                        </div>
                      </div>
                    ) : (
                      (configuration?.path || nativeTool?.path) && (
                        <div className="developer-tool-row">
                          <span className="ui-label">
                            {tr("可执行文件路径")}
                          </span>
                          <code className="developer-tool-location">
                            {configuration?.path || nativeTool?.path}
                          </code>
                        </div>
                      )
                    )}
                    {showTerminal && (
                      <div className="developer-tool-terminal">
                        {setupInTerminal && (
                          <p className="ui-hint">
                            {tr("在终端完成配置后，回到这里重新检测。")}
                          </p>
                        )}
                        <button
                          type="button"
                          className={
                            "ui-button " +
                            (setupInTerminal
                              ? "ui-button--primary"
                              : "ui-button--ghost")
                          }
                          disabled={
                            !terminalMatchesPath ||
                            terminalOpening ||
                            checking ||
                            maintaining ||
                            busy
                          }
                          aria-busy={terminalOpening}
                          onClick={() => void openTerminal()}
                        >
                          {terminalOpening ? (
                            <span className="ui-spinner" aria-hidden="true" />
                          ) : (
                            <DesignIcon name="terminal" />
                          )}
                          <span>{tr("在终端打开")}</span>
                        </button>
                      </div>
                    )}
                    {terminalError && (
                      <ErrorNotice
                        className="developer-tool-feedback ui-hint"
                        error={terminalError}
                        role="alert"
                      />
                    )}
                    {(configuration || nativeTool) &&
                      mode === "auto" &&
                      (checking ||
                        feedbackError ||
                        (!setupInTerminal &&
                          (configuration?.error || nativeTool?.error))) && (
                        <div
                          className="developer-tool-feedback"
                          role="status"
                          aria-live="polite"
                          aria-atomic="true"
                        >
                          {checking ? (
                            <p className="ui-hint">
                              {tr("正在检测 ")}
                              {current.command}
                              {tr(" 并读取版本信息…")}
                            </p>
                          ) : (
                            (feedbackError || !setupInTerminal) && (
                              <ErrorNotice
                                className="ui-hint"
                                fallback="未能检测本机工具。请确认它能在终端中运行。"
                                error={
                                  feedbackError ||
                                  configuration?.error ||
                                  nativeTool?.error
                                }
                              />
                            )
                          )}
                        </div>
                      )}
                    {mode === "manual" &&
                      !checking &&
                      !feedbackError &&
                      !setupInTerminal &&
                      !!configuration?.error && (
                        <ErrorNotice
                          className="developer-tool-feedback ui-hint"
                          error={configuration.error}
                          fallback="未能检测本机工具。请确认它能在终端中运行。"
                          role="status"
                        />
                      )}
                    {isAgentToolId(current.id) && (
                      <ToolPackageControls
                        key={current.id}
                        id={current.id}
                        version={
                          configuration?.version || nativeTool?.version || ""
                        }
                        view={configuration?.package}
                        missing={status === "未找到"}
                        ready={status === "可用"}
                        setupInTerminal={setupInTerminal}
                        manual={
                          mode === "manual" || configuration?.mode === "manual"
                        }
                        disabled={checking || busy}
                      />
                    )}
                  </div>
                </form>
              </article>
              {toolSettings && configuration?.status === "ready" && (
                <ToolModelCatalog
                  key={current.id}
                  name={current.name}
                  configuration={configuration}
                  onRefresh={() => toolSettings.refreshModels(current.id)}
                />
              )}
            </div>
          )}
        </section>
      )}
      {section === "updates" && (
        <SoftwareUpdates version={version} onUnavailable={onUnavailable} />
      )}
    </section>
  );
}
