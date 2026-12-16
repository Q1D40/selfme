import type { Reply } from "./contracts.ts";

export const voiceSampleRate = 16_000;
export const voiceMaxSeconds = 120;
export const voiceMaxBytes = voiceSampleRate * voiceMaxSeconds * 2;
export const voiceMaxFrameBytes = (voiceSampleRate * 2) / 5;
export const composerTextLimit = 24_000;

export const voiceErrors = {
  permission: "请在系统设置中允许 SelfMe 使用麦克风。",
  missingDevice: "未找到可用的麦克风。",
  interrupted: "麦克风已断开，请检查设备后重试。",
  capture: "无法使用麦克风，请检查设备后重试。",
  quiet: "没听清，请再说一次。",
  unavailable: "本机语音组件不可用，请检查应用安装。",
  transcription: "听写中断，请再试一次。",
  fullDraft: "草稿空间不足，请缩短草稿后再试。",
} as const;

export type VoiceInputEvent =
  | { id: string; type: "text"; text: string; partial: string }
  | { id: string; type: "error"; error: string };

export interface VoiceInputHost {
  authorize(): Promise<Reply<null>>;
  start(id: string): Promise<Reply<null>>;
  write(id: string, pcm: Uint8Array): void;
  finish(id: string): Promise<Reply<string>>;
  cancel(id: string): Promise<void>;
  subscribe(listener: (event: VoiceInputEvent) => void): () => void;
  openSettings(): Promise<Reply<null>>;
}

/** PCM is signed little-endian, mono, at 16 kHz. */
export function validVoiceAudio(pcm: unknown): pcm is Uint8Array {
  return (
    pcm instanceof Uint8Array &&
    pcm.byteLength > 0 &&
    pcm.byteLength <= voiceMaxBytes &&
    pcm.byteLength % 2 === 0
  );
}
