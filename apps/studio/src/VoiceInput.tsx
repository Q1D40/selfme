import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import { voiceErrors } from "../../../packages/contracts/src/voice-input.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { SettingSelect } from "./SettingSelect.tsx";
import { useT } from "./localization.tsx";
import {
  voiceLevelCount,
  voiceTestScope,
  type VoiceInputController,
} from "./useVoiceInput.ts";
import type { VoiceDevice } from "./voice-input.ts";
import "./voice-input.css";

function VoiceWaveform({ levels }: { levels: readonly number[] }) {
  const missing = voiceLevelCount - levels.length;
  return (
    <span className="voice-levels" aria-hidden="true">
      {Array.from({ length: voiceLevelCount }, (_, i) => (
        <i key={i} style={{ height: 3 + (levels[i - missing] ?? 0) * 13 }} />
      ))}
    </span>
  );
}

export function VoiceInputNotice({
  voice,
  scope,
}: {
  voice: VoiceInputController;
  scope: string;
}) {
  const tr = useT();
  const failure = voice.failure?.scope === scope ? voice.failure.text : null;
  if (!failure) return null;
  return (
    <div className="voice-input-notice" role="status">
      <DesignIcon name="alert-circle" />
      <span>{tr(failure)}</span>
      {failure === voiceErrors.permission && (
        <button
          type="button"
          className="ui-button ui-button--small ui-button--outline"
          onClick={() => void voice.settings(scope)}
        >
          {tr("打开系统设置")}
        </button>
      )}
      <button
        className="icon-button voice-input-cancel"
        type="button"
        aria-label={tr("关闭提示")}
        onClick={voice.dismiss}
      >
        <DesignIcon name="x" />
      </button>
    </div>
  );
}

export function VoiceInputControl({
  voice,
  scope,
  disabled,
  onStart,
}: {
  voice: VoiceInputController;
  scope: string;
  disabled?: boolean;
  onStart: () => void;
}) {
  const tr = useT();
  const levels = useSyncExternalStore(
    voice.subscribe,
    voice.getLevels,
    voice.getLevels,
  );
  if (!voice.service) return null;
  const phase = voice.active?.scope === scope ? voice.active.phase : null;
  const listening = phase === "listening";
  const label = tr(listening ? "停止听写" : "语音输入");
  const cancelLabel = tr("取消听写");
  const cancelOnEscape = (event: KeyboardEvent) => {
    if (phase && event.key === "Escape") {
      event.preventDefault();
      voice.cancel();
    }
  };
  return (
    <div
      className="voice-input-control"
      data-phase={phase ?? "idle"}
      onKeyDown={cancelOnEscape}
    >
      {phase && (
        <span className="voice-input-status" role="status">
          {listening ? (
            <VoiceWaveform levels={levels} />
          ) : (
            <span className="voice-input-spinner" aria-hidden="true" />
          )}
          <span className="voice-input-status-label">
            {tr(
              listening
                ? "听写中"
                : phase === "opening"
                  ? "打开麦克风…"
                  : "补齐句尾…",
            )}
          </span>
        </span>
      )}
      {(!phase || listening) && (
        <button
          type="button"
          className="icon-button voice-input-button"
          aria-label={label}
          title={label}
          disabled={!listening && (disabled || !!voice.active)}
          onMouseDown={(event) => event.preventDefault()}
          onClick={listening ? () => void voice.stop() : onStart}
        >
          <DesignIcon name={listening ? "square" : "microphone"} />
        </button>
      )}
      {phase && (
        <button
          type="button"
          className="icon-button voice-input-cancel"
          aria-label={cancelLabel}
          title={cancelLabel}
          onClick={voice.cancel}
        >
          <DesignIcon name="x" />
        </button>
      )}
    </div>
  );
}

export function VoiceDraftPreview({
  voice,
  scope,
}: {
  voice: VoiceInputController;
  scope: string;
}) {
  const tr = useT();
  const preview = useSyncExternalStore(
    voice.subscribe,
    voice.getPreview,
    voice.getPreview,
  );
  const viewport = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (viewport.current)
      viewport.current.scrollTop = viewport.current.scrollHeight;
  }, [preview]);
  if (preview?.scope !== scope || !(preview.text || preview.partial))
    return null;
  return (
    <div
      className="voice-composer-text"
      ref={viewport}
      aria-label={tr("听写预览")}
    >
      {preview.text}
      <span className="voice-text-partial">{preview.partial}</span>
    </div>
  );
}

function MicrophoneFeedback({
  voice,
  result,
}: {
  voice: VoiceInputController;
  result: string;
}) {
  const tr = useT();
  const phase =
    voice.active?.scope === voiceTestScope ? voice.active.phase : null;
  const store = useSyncExternalStore(
    voice.subscribe,
    voice.getPreview,
    voice.getPreview,
  );
  const levels = useSyncExternalStore(
    voice.subscribe,
    voice.getLevels,
    voice.getLevels,
  );
  const preview = store?.scope === voiceTestScope ? store : null;
  const text = result || preview?.text;
  const partial = result ? "" : preview?.partial;
  const received = levels.some((level) => level >= 0.09);
  if (!phase && !result && voice.failure?.scope !== voiceTestScope) return null;

  return (
    <div className="voice-settings-feedback">
      {phase && (
        <div className="voice-settings-meter" role="status">
          {phase === "listening" && <VoiceWaveform levels={levels} />}
          {tr(
            phase === "opening"
              ? "打开麦克风…"
              : phase === "finishing"
                ? "补齐句尾…"
                : received
                  ? "收到声音"
                  : "请说一句话",
          )}
        </div>
      )}
      {(text || partial) && (
        <p
          className="voice-settings-sample"
          aria-live={result ? "polite" : "off"}
        >
          {text}
          <span className="voice-text-partial">{partial}</span>
        </p>
      )}
      <VoiceInputNotice voice={voice} scope={voiceTestScope} />
    </div>
  );
}

export function VoiceInputSettings({ voice }: { voice: VoiceInputController }) {
  const tr = useT();
  const [devices, setDevices] = useState<VoiceDevice[]>([]);
  const [sample, setSample] = useState("");
  const service = voice.service;
  const phase = voice.active?.phase;
  const testing = voice.active?.scope === voiceTestScope;
  const listening = testing && phase === "listening";
  const opening = testing && phase === "opening";
  useEffect(() => {
    if (!service) return;
    let alive = true;
    function refresh() {
      void service
        ?.devices()
        .then((result) => {
          if (alive) setDevices(result);
        })
        .catch(() => {});
    }
    refresh();
    const removeListener = service.onDevicesChanged(refresh);
    return () => {
      alive = false;
      removeListener();
    };
  }, [service, phase]);
  const selected = devices.some((device) => device.id === voice.device)
    ? voice.device
    : "";
  const canStop = opening || listening;
  const label = tr(canStop ? "停止测试" : "测试麦克风");
  return (
    <div className="ui-setting-row voice-setting-row">
      <div className="voice-settings-controls">
        <div>
          <span className="ui-setting-title">{tr("语音输入")}</span>
          <p className="ui-hint">{tr("说话时，文字会显示在输入框。")}</p>
        </div>
        <div className="voice-settings-actions">
          <SettingSelect
            label={tr("麦克风")}
            value={selected}
            disabled={!!voice.active}
            options={[
              { value: "", label: tr("系统默认") },
              ...devices.map(({ id, label }) => ({ value: id, label })),
            ]}
            onSelect={(value) => {
              setSample("");
              voice.dismiss();
              voice.saveDevice(value);
            }}
          />
          <button
            type="button"
            className="ui-button ui-button--outline"
            aria-label={label}
            disabled={!!voice.active && !canStop}
            onClick={() => {
              if (opening) return voice.cancel();
              if (listening) return void voice.stop();
              setSample("");
              void voice.start(voiceTestScope, setSample);
            }}
          >
            {tr(canStop ? "停止测试" : "测试")}
          </button>
        </div>
      </div>
      <MicrophoneFeedback voice={voice} result={sample} />
    </div>
  );
}
