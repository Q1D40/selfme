import type { Reply } from "../../../packages/contracts/src/contracts.ts";
import {
  voiceErrors,
  type VoiceInputHost,
} from "../../../packages/contracts/src/voice-input.ts";
import workletUrl from "./voice-capture-worklet.js?url&no-inline";

export type VoiceDevice = { id: string; label: string };
export type VoiceRecording = {
  finish(): Promise<Reply<string>>;
  cancel(): void;
};
export type VoiceRecordingOptions = {
  id: string;
  device: string;
  signal: AbortSignal;
  onText(text: string, partial: string): void;
  onLevel(level: number): void;
  onError(error: string): void;
};

export interface StudioVoiceInput {
  devices(): Promise<VoiceDevice[]>;
  onDevicesChanged(listener: () => void): () => void;
  record(options: VoiceRecordingOptions): Promise<VoiceRecording>;
  openSettings(): Promise<Reply<null>>;
}

function captureError(error: unknown) {
  const name = error instanceof DOMException ? error.name : null;
  if (name === "NotAllowedError" || name === "SecurityError")
    return voiceErrors.permission;
  if (name === "NotFoundError" || name === "OverconstrainedError")
    return voiceErrors.missingDevice;
  return voiceErrors.capture;
}

async function microphone(device: string, signal: AbortSignal) {
  const media = navigator.mediaDevices;
  if (!media) throw new Error(voiceErrors.missingDevice);
  const audio = {
    channelCount: { ideal: 1 },
    echoCancellation: true,
    noiseSuppression: true,
  };
  try {
    return await media.getUserMedia({
      audio: device ? { ...audio, deviceId: { exact: device } } : audio,
    });
  } catch (error) {
    if (
      device &&
      captureError(error) === voiceErrors.missingDevice &&
      !signal.aborted
    )
      return await media.getUserMedia({ audio });
    throw error;
  }
}

async function record(
  host: VoiceInputHost,
  options: VoiceRecordingOptions,
): Promise<VoiceRecording> {
  const { id, device, signal, onText, onLevel, onError } = options;
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  let capture: AudioWorkletNode | undefined;
  let resolveFlush: (() => void) | undefined;
  let closed = false;
  let authorized = false;
  let listening = false;
  const disconnect = host.subscribe((event) => {
    if (event.id !== id || closed) return;
    if (event.type === "text") onText(event.text, event.partial);
    else {
      cancel();
      onError(event.error);
    }
  });
  const stopMicrophone = () => {
    for (const track of stream?.getTracks() ?? []) {
      track.removeEventListener("ended", interrupted);
      track.stop();
    }
    stream = undefined;
    if (capture) {
      capture.disconnect();
      capture.port.close();
      capture = undefined;
    }
    if (context && context.state !== "closed")
      void context.close().catch(() => {});
    context = undefined;
  };
  const close = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", cancel);
    stopMicrophone();
    disconnect();
    resolveFlush?.();
  };
  function cancel() {
    if (closed) return;
    close();
    if (authorized) void host.cancel(id).catch(() => {});
  }
  function interrupted() {
    cancel();
    onError(voiceErrors.interrupted);
  }

  signal.addEventListener("abort", cancel, { once: true });
  try {
    const permission = await host.authorize();
    if (!permission.ok) throw new Error(permission.error);
    signal.throwIfAborted();
    stream = await microphone(device, signal);
    signal.throwIfAborted();
    context = new AudioContext();
    authorized = true;
    const [ready] = await Promise.all([
      host.start(id),
      context.audioWorklet.addModule(workletUrl),
    ]);
    if (!ready.ok) throw new Error(ready.error);
    signal.throwIfAborted();
    capture = new AudioWorkletNode(context, "selfme-voice-capture");
    capture.onprocessorerror = interrupted;
    capture.port.onmessage = ({ data }) => {
      if (closed) return;
      if (data.type === "end") resolveFlush?.();
      if (data.type !== "audio") return;
      host.write(id, data.pcm);
      onLevel(data.level);
    };
    context
      .createMediaStreamSource(stream)
      .connect(capture)
      .connect(context.destination);
    for (const track of stream.getAudioTracks())
      track.addEventListener("ended", interrupted, { once: true });
    await context.resume();
    signal.throwIfAborted();
    listening = true;
  } catch (error) {
    // A permission or capture prompt can settle after a switch to another conversation.
    stopMicrophone();
    cancel();
    throw error instanceof DOMException
      ? new Error(captureError(error))
      : error;
  }

  return {
    cancel,
    async finish() {
      if (!listening || closed || !capture)
        return { ok: false, error: voiceErrors.transcription, cancelled: true };
      listening = false;
      try {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => resolveFlush?.(), 250);
          resolveFlush = () => {
            clearTimeout(timer);
            resolveFlush = undefined;
            resolve();
          };
          capture!.port.postMessage("finish");
        });
        stopMicrophone();
        signal.throwIfAborted();
        return await host.finish(id);
      } finally {
        close();
      }
    },
  };
}

export function desktopVoiceInput(host: VoiceInputHost): StudioVoiceInput {
  return {
    openSettings: () => host.openSettings(),
    async devices() {
      const listed = (await navigator.mediaDevices?.enumerateDevices()) ?? [];
      return listed
        .filter(
          (device) =>
            device.kind === "audioinput" &&
            device.deviceId &&
            device.deviceId !== "default" &&
            device.deviceId !== "communications" &&
            device.label,
        )
        .map((device) => ({ id: device.deviceId, label: device.label }));
    },
    onDevicesChanged(listener) {
      navigator.mediaDevices?.addEventListener("devicechange", listener);
      return () =>
        navigator.mediaDevices?.removeEventListener("devicechange", listener);
    },
    record: (options) => record(host, options),
  };
}
