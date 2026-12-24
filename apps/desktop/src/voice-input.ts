import {
  app,
  shell,
  systemPreferences,
  utilityProcess,
  type UtilityProcess,
} from "electron";
import { access } from "node:fs/promises";
import path from "node:path";
import type { Reply } from "../../../packages/contracts/src/contracts.ts";
import {
  validVoiceAudio,
  voiceErrors,
  voiceMaxBytes,
  voiceMaxFrameBytes,
  voiceMaxSeconds,
  type VoiceInputEvent,
} from "../../../packages/contracts/src/voice-input.ts";
import type { VoiceWorkerEvent, VoiceWorkerRequest } from "./voice-worker.ts";

type Session = {
  id: string;
  child: UtilityProcess;
  bytes: number;
  ready?: (reply: Reply<null>) => void;
  finish?: (reply: Reply<string>) => void;
  timeout?: NodeJS.Timeout;
};

export class VoiceInput {
  private active: Session | null = null;
  private readonly binary: string;
  private readonly weights: string;

  constructor(
    private readonly entrypoint: string,
    private readonly publish: (event: VoiceInputEvent) => void,
  ) {
    const directory = app.isPackaged
      ? path.join(process.resourcesPath, "voice-input")
      : path.join(path.dirname(entrypoint), "../voice-input");
    this.weights = path.join(directory, "weights");
    this.binary = app.isPackaged
      ? path.join(directory, "native", "sherpa-onnx.node")
      : path.join(
          directory,
          "native",
          process.platform,
          process.arch,
          "sherpa-onnx.node",
        );
  }

  async authorize(): Promise<Reply<null>> {
    try {
      await Promise.all([
        access(this.binary),
        ...["encoder.onnx", "decoder.onnx", "joiner.onnx", "tokens.txt"].map(
          (name) => access(path.join(this.weights, name)),
        ),
      ]);
    } catch {
      return { ok: false, error: voiceErrors.unavailable };
    }
    return this.authorizeMicrophone();
  }

  get recording() {
    return this.active !== null;
  }

  async authorizeMicrophone(): Promise<Reply<null>> {
    try {
      const supported =
        process.platform === "darwin" || process.platform === "win32";
      const status = supported
        ? systemPreferences.getMediaAccessStatus("microphone")
        : "unknown";
      const permitted =
        status !== "denied" &&
        status !== "restricted" &&
        (process.platform !== "darwin" ||
          status === "granted" ||
          (await systemPreferences.askForMediaAccess("microphone")));
      return permitted
        ? { ok: true, value: null }
        : { ok: false, error: voiceErrors.permission };
    } catch {
      return { ok: false, error: voiceErrors.capture };
    }
  }

  async openSettings(): Promise<Reply<null>> {
    const url =
      process.platform === "darwin"
        ? "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
        : process.platform === "win32"
          ? "ms-settings:privacy-microphone"
          : null;
    try {
      if (!url) return { ok: false, error: voiceErrors.permission };
      await shell.openExternal(url);
      return { ok: true, value: null };
    } catch {
      return { ok: false, error: voiceErrors.permission };
    }
  }

  start(id: string): Promise<Reply<null>> {
    if (this.active)
      return Promise.resolve({ ok: false, error: voiceErrors.transcription });
    return new Promise((resolve) => {
      let child: UtilityProcess;
      try {
        child = utilityProcess.fork(
          this.entrypoint,
          [this.binary, this.weights],
          {
            serviceName: "SelfMe Dictation",
            stdio: "ignore",
          },
        );
      } catch {
        resolve({ ok: false, error: voiceErrors.unavailable });
        return;
      }
      const session: Session = { id, child, bytes: 0, ready: resolve };
      this.active = session;
      this.deadline(session, 25_000);
      child.on("message", (event: VoiceWorkerEvent) => {
        if (this.active !== session) return;
        if (event.type === "ready" && session.ready) {
          session.ready({ ok: true, value: null });
          session.ready = undefined;
          this.deadline(session, (voiceMaxSeconds + 8) * 1000);
        } else if (event.type === "text") {
          this.publish({ id, ...event });
        } else if (event.type === "done") {
          this.settle(session, event.reply);
        }
      });
      child.once("exit", () => this.failed(session));
    });
  }

  write(id: string, pcm: unknown) {
    const session = this.active;
    if (
      !session ||
      session.id !== id ||
      session.ready ||
      session.finish ||
      !validVoiceAudio(pcm) ||
      pcm.byteLength > voiceMaxFrameBytes
    )
      return;
    const length = Math.min(pcm.byteLength, voiceMaxBytes - session.bytes);
    if (!length) return;
    session.bytes += length;
    this.post(session, { type: "audio", pcm: pcm.subarray(0, length) });
  }

  finish(id: string): Promise<Reply<string>> {
    const session = this.active;
    if (!session || session.id !== id || session.ready || session.finish)
      return Promise.resolve({
        ok: false,
        error: voiceErrors.transcription,
        cancelled: true,
      });
    return new Promise((resolve) => {
      session.finish = resolve;
      this.deadline(session, 12_000);
      this.post(session, { type: "finish" });
    });
  }

  cancel(id?: string) {
    const session = this.active;
    if (session && (id === undefined || session.id === id))
      this.settle(session, {
        ok: false,
        error: voiceErrors.transcription,
        cancelled: true,
      });
  }

  private deadline(session: Session, milliseconds: number) {
    clearTimeout(session.timeout);
    session.timeout = setTimeout(() => this.failed(session), milliseconds);
  }

  private post(session: Session, request: VoiceWorkerRequest) {
    try {
      session.child.postMessage(request);
    } catch {
      this.failed(session);
    }
  }

  private failed(session: Session) {
    this.settle(session, {
      ok: false,
      error: session.ready
        ? voiceErrors.unavailable
        : voiceErrors.transcription,
    });
  }

  private settle(session: Session, reply: Reply<string>) {
    if (this.active !== session) return;
    this.active = null;
    clearTimeout(session.timeout);
    session.child.kill();
    if (session.ready) {
      session.ready(
        reply.ok ? { ok: false, error: voiceErrors.unavailable } : reply,
      );
    } else if (session.finish) {
      session.finish(reply);
    } else if (!reply.ok && !reply.cancelled) {
      this.publish({ id: session.id, type: "error", error: reply.error });
    }
  }
}
