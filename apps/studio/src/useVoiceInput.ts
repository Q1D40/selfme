import { useCallback, useEffect, useRef, useState } from "react";
import {
  voiceErrors,
  voiceMaxSeconds,
} from "../../../packages/contracts/src/voice-input.ts";
import { useUIPreferences } from "./runtime.tsx";
import type { StudioVoiceInput, VoiceRecording } from "./voice-input.ts";

type Active = { scope: string; phase: "opening" | "listening" | "finishing" };
type Preview = { scope: string; text: string; partial: string };
type Job = {
  scope: string;
  abort: AbortController;
  active: Active;
  timer?: ReturnType<typeof setTimeout>;
  recording?: VoiceRecording;
  onText: (text: string) => string | void;
};

export const voiceTestScope = "microphone-test";
export const voiceLevelCount = 7;
const emptyLevels: readonly number[] = [];

export function useVoiceInput(
  service: StudioVoiceInput | undefined,
  visibleScope: string | null,
) {
  const preferences = useUIPreferences();
  const [device, setDevice] = useState(() =>
    preferences.read("selfme-app-microphone", ""),
  );
  const [active, setActive] = useState<Active | null>(null);
  const [failure, setFailure] = useState<{
    scope: string;
    text: string;
  } | null>(null);
  const current = useRef<Job | null>(null);
  const preview = useRef<Preview | null>(null);
  const levels = useRef(emptyLevels);
  const watchers = useRef(new Set<() => void>());
  const subscribe = useCallback((listener: () => void) => {
    watchers.current.add(listener);
    return () => {
      watchers.current.delete(listener);
    };
  }, []);
  const getPreview = useCallback(() => preview.current, []);
  const getLevels = useCallback(() => levels.current, []);
  const notify = useCallback(() => {
    for (const listener of watchers.current) listener();
  }, []);

  function saveDevice(value: string) {
    setDevice(value);
    preferences.write("selfme-app-microphone", value);
  }

  const clear = useCallback(
    (job: Job) => {
      if (current.current !== job) return false;
      current.current = null;
      clearTimeout(job.timer);
      preview.current = null;
      levels.current = emptyLevels;
      notify();
      setActive(null);
      return true;
    },
    [notify],
  );

  const fail = useCallback(
    (job: Job, error: string) => {
      const displayed =
        preview.current?.scope === job.scope
          ? preview.current.text + preview.current.partial
          : "";
      if (!clear(job)) return;
      job.abort.abort();
      job.recording?.cancel();
      const issue =
        displayed && job.scope !== voiceTestScope
          ? job.onText(displayed.trim())
          : undefined;
      setFailure({ scope: job.scope, text: issue || error });
    },
    [clear],
  );

  const cancel = useCallback(() => {
    const job = current.current;
    if (!job || !clear(job)) return;
    job.abort.abort();
    job.recording?.cancel();
  }, [clear]);

  const stop = useCallback(async () => {
    const job = current.current;
    if (!job || job.active.phase !== "listening" || !job.recording) return;
    clearTimeout(job.timer);
    job.active = { ...job.active, phase: "finishing" };
    setActive(job.active);
    try {
      const reply = await job.recording.finish();
      if (!reply.ok) {
        if (reply.cancelled) clear(job);
        else fail(job, reply.error);
        return;
      }
      if (!clear(job)) return;
      const issue = job.onText(reply.value);
      if (issue) setFailure({ scope: job.scope, text: issue });
    } catch {
      fail(job, voiceErrors.transcription);
    }
  }, [clear, fail]);

  async function start(scope: string, onText: Job["onText"]) {
    if (!service || current.current) return;
    const opening = { scope, phase: "opening" as const };
    const job: Job = {
      scope,
      abort: new AbortController(),
      active: opening,
      onText,
    };
    setFailure(null);
    current.current = job;
    setActive(opening);
    try {
      const recording = await service.record({
        id: crypto.randomUUID(),
        device,
        signal: job.abort.signal,
        onText(text, partial) {
          if (current.current !== job) return;
          preview.current = { scope, text, partial };
          notify();
        },
        onLevel(level) {
          if (current.current !== job) return;
          levels.current = [...levels.current, level].slice(-voiceLevelCount);
          notify();
        },
        onError: (error) => fail(job, error),
      });
      if (current.current !== job) {
        recording.cancel();
        return;
      }
      job.recording = recording;
      job.active = { scope, phase: "listening" };
      setActive(job.active);
      job.timer = setTimeout(
        () => void stop(),
        (scope === voiceTestScope ? 15 : voiceMaxSeconds) * 1000,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      const copy =
        Object.values(voiceErrors).find((value) => value === message) ??
        voiceErrors.capture;
      fail(job, copy);
    }
  }

  useEffect(() => {
    const job = current.current;
    if (!job || job.scope === visibleScope) return;
    if (job.scope === voiceTestScope || job.active.phase === "opening")
      cancel();
    else if (job.active.phase === "listening") void stop();
  }, [visibleScope, cancel, stop]);

  useEffect(() => {
    function onHidden() {
      if (document.visibilityState !== "hidden" || !current.current) return;
      if (
        current.current.scope === voiceTestScope ||
        current.current.active.phase === "opening"
      )
        cancel();
      else void stop();
    }
    document.addEventListener("visibilitychange", onHidden);
    return () => document.removeEventListener("visibilitychange", onHidden);
  }, [cancel, stop]);

  useEffect(
    () => () => {
      const job = current.current;
      current.current = null;
      if (!job) return;
      clearTimeout(job.timer);
      job.abort.abort();
      job.recording?.cancel();
    },
    [],
  );

  return {
    service,
    device,
    saveDevice,
    active,
    failure,
    start,
    stop,
    cancel,
    subscribe,
    getPreview,
    getLevels,
    dismiss: () => setFailure(null),
    async settings(scope: string) {
      try {
        const reply = await service?.openSettings();
        if (reply && !reply.ok) setFailure({ scope, text: reply.error });
      } catch {
        setFailure({ scope, text: voiceErrors.permission });
      }
    },
  };
}

export type VoiceInputController = ReturnType<typeof useVoiceInput>;
