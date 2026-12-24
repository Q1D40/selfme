import { voiceErrors } from "../../../packages/contracts/src/voice-input.ts";

export function captureError(error: unknown) {
  const name = error instanceof DOMException ? error.name : null;
  if (name === "NotAllowedError" || name === "SecurityError")
    return voiceErrors.permission;
  if (name === "NotFoundError" || name === "OverconstrainedError")
    return voiceErrors.missingDevice;
  return voiceErrors.capture;
}

export async function microphone(
  device: string,
  signal: AbortSignal,
  { fallbackToDefault = true } = {},
) {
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
      fallbackToDefault &&
      device &&
      captureError(error) === voiceErrors.missingDevice &&
      !signal.aborted
    )
      return await media.getUserMedia({ audio });
    throw error;
  }
}
