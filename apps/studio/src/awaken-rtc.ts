import type {
  AwakenFailure,
  AwakenHost,
} from "../../../packages/contracts/src/awaken.ts";
import { microphone } from "./voice-microphone.ts";
export type LivePacket = Record<string, unknown>;
export type ConnectProgress = "permission" | "device" | "network" | "media";
export interface LiveStart {
  probe?: boolean;
  reconnect?: boolean;
  transport?: (
    result:
      | "disconnected"
      | "done"
      | "connection_lost"
      | "close_requested"
      | "expired"
      | "content"
      | "remote_hangup"
      | "closed",
  ) => void;
  host: AwakenHost;
  id: string;
  locale: "zh-CN" | "en";
  device: string;
  key?: string;
  signal: AbortSignal;
  progress?: (stage: ConnectProgress) => void;
  media?: (state: "confirmed" | "stalled" | "unavailable") => void;
  event: (value: LivePacket) => void;
  failed: (reason: AwakenFailure) => void;
  levels: (input: number, output: number) => void;
}
export interface LiveTransport {
  start(options: LiveStart): Promise<void>;
  replacement?(): LiveTransport;
  send(value: LivePacket): boolean;
  read?(text: string, lang: string, finished: (ok: boolean) => void): void;
  cancelReading?(): void;
  prepareMicrophone(signal: AbortSignal): Promise<void>;
  enableMicrophone(): boolean;
  releaseMicrophone(): void;
  silence(): void;
  video(png: string | null): Promise<boolean>;
  close(): void;
}
export class LiveError extends Error {
  constructor(readonly code: AwakenFailure) {
    super(code);
  }
}
function meter(context: AudioContext, stream: MediaStream) {
  const node = context.createAnalyser();
  node.fftSize = 1024;
  const data = new Float32Array(node.fftSize);
  const source = context.createMediaStreamSource(stream);
  source.connect(node);
  return {
    level() {
      node.getFloatTimeDomainData(data);
      let sum = 0;
      for (const value of data) sum += value * value;
      return Math.min(1, Math.sqrt(sum / data.length) * 10);
    },
    disconnect() {
      source.disconnect();
      node.disconnect();
    },
  };
}

function gathered(pc: RTCPeerConnection, signal: AbortSignal) {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const finish = (e?: AwakenFailure) => {
      clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", change);
      signal.removeEventListener("abort", abort);
      if (e) reject(new LiveError(e));
      else resolve();
    };
    function abort() {
      finish("cancelled");
    }
    function change() {
      if (pc.iceGatheringState === "complete") finish();
    }
    const timer = setTimeout(() => finish("network"), 10000);
    pc.addEventListener("icegatheringstatechange", change);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

// Negotiate video up front. The native computer driver supplies individual
// window frames only while Awaken is active. Never request a camera.
export class LiveRTC implements LiveTransport {
  private pc?: RTCPeerConnection;
  private channel?: RTCDataChannel;
  private input?: Pick<LiveStart, "device" | "failed">;
  private mic?: {
    stream: MediaStream;
    track: MediaStreamTrack;
    meter: ReturnType<typeof meter>;
  };
  private audioSender?: RTCRtpSender;
  private captureEpoch = 0;
  private speaker?: HTMLAudioElement;
  private context?: AudioContext;
  private videoSender?: RTCRtpTransceiver;
  private canvas?: HTMLCanvasElement;
  private picture?: MediaStreamTrack;
  private frameEpoch = 0;
  private media?: LiveStart["media"];
  private mediaCheck = 0;
  private lastSent = 0;
  private lastProgress = 0;
  private videoHealth?: "confirmed" | "stalled" | "unavailable";
  private health(state: NonNullable<LiveRTC["videoHealth"]>) {
    if (state === this.videoHealth || this.closed) return;
    this.videoHealth = state;
    this.media?.(state);
  }
  // A negotiated track and canvas.requestFrame() do not prove the encoder
  // emitted anything. Observe local RTP counters, never log stats or SDP.
  private checkVideo(sender: RTCRtpSender, track: MediaStreamTrack) {
    const now = performance.now();
    if (now < this.mediaCheck) return;
    this.mediaCheck = now + 1200;
    if (!this.lastProgress) this.lastProgress = now;
    void sender
      .getStats()
      .then((report) => {
        if (this.closed || track !== this.picture) return;
        let sent = 0;
        report.forEach((stat) => {
          if (stat.type === "outbound-rtp" && stat.kind === "video")
            sent += stat.framesSent ?? stat.framesEncoded ?? 0;
        });
        if (sent > this.lastSent) {
          this.lastProgress = now;
          this.health("confirmed");
        } else if (now - this.lastProgress > 4200) this.health("stalled");
        this.lastSent = sent;
      })
      .catch(() => {});
  }
  private closed = false;
  private opened = false;
  private timer?: ReturnType<typeof setInterval>;
  private resumeAt = 0;
  private disconnected?: ReturnType<typeof setTimeout>;
  replacement() {
    return new LiveRTC();
  }

  async start(options: LiveStart) {
    const { host, id, signal, locale, event, failed, levels } = options;
    const check = () => {
      if (this.closed || signal.aborted) throw new LiveError("cancelled");
    };
    check();
    options.progress?.("device");
    const context = (this.context = new AudioContext());
    void context.resume().catch(() => {
      if (!this.closed) failed("playback");
    });
    const pc = (this.pc = new RTCPeerConnection());
    if (!options.probe) {
      this.input = { device: options.device, failed };
      await this.prepareMicrophone(signal);
      check();
    } else pc.addTransceiver("audio", { direction: "sendrecv" });
    let output = () => 0;
    if (!options.probe) window.speechSynthesis?.getVoices();
    const speaker = (this.speaker = new Audio());
    // Remote audio can precede transcripts and tool calls. Keep it inaudible
    // from the first packet, even when a late remote reply arrives.
    speaker.volume = 0;
    pc.onconnectionstatechange = () => {
      if (this.closed) return;
      if (pc.connectionState === "disconnected") {
        if (this.disconnected) return;
        options.transport?.("disconnected");
        // A transient network handover can recover on the same peer.
        this.disconnected = setTimeout(() => {
          this.disconnected = undefined;
          if (!this.closed && pc.connectionState !== "connected")
            failed("connection");
        }, 3200);
        return;
      }
      if (pc.connectionState === "connected" && this.disconnected) {
        clearTimeout(this.disconnected);
        this.disconnected = undefined;
        options.transport?.("done");
      }
      if (["failed", "closed"].includes(pc.connectionState))
        failed("connection");
    };
    pc.ontrack = (e) => {
      if (this.closed || options.probe || e.track.kind !== "audio") return;
      const remote = new MediaStream([e.track]);
      output = meter(context, remote).level;
      speaker.srcObject = remote;
      e.track.onended = () => {
        if (!this.closed) failed("connection");
      };
      void speaker.play().catch(() => {
        if (!this.closed) failed("playback");
      });
    };
    const codecs = RTCRtpSender.getCapabilities("video")?.codecs;
    if (codecs?.some((c) => c.mimeType.toLowerCase() === "video/h264")) {
      // Budget for sparse window updates from the first negotiation. A camera
      // frame rate can stall the macOS H.264 encoder after the first frame.
      this.videoSender = pc.addTransceiver("video", {
        direction: "sendonly",
        sendEncodings: [{ maxFramerate: 4, maxBitrate: 1_500_000 }],
      });
      this.videoSender.setCodecPreferences(
        codecs.filter((c) => c.mimeType.toLowerCase() === "video/h264"),
      );
    }
    const dc = (this.channel = pc.createDataChannel("oai-events"));
    dc.onclose = dc.onerror = () => {
      if (!this.closed) failed("connection");
    };
    const ready = Promise.withResolvers<void>();
    dc.onmessage = (e) => {
      if (typeof e.data !== "string" || e.data.length > 2_000_000) return;
      let packet: LivePacket;
      try {
        packet = JSON.parse(e.data);
      } catch {
        return;
      }
      if (!packet || typeof packet.type !== "string") return;
      if (packet.type === "session.closed") {
        const reason = packet.reason;
        if (!this.closed) {
          options.transport?.(
            reason === "expired" ||
              reason === "content" ||
              reason === "remote_hangup" ||
              reason === "connection_lost" ||
              reason === "close_requested"
              ? reason
              : "closed",
          );
          failed(
            reason === "connection_lost"
              ? "connection"
              : reason === "expired"
                ? "limit"
                : "closed",
          );
        }
        pc.close();
        return;
      }
      if (this.closed) return;
      if (packet.type === "session.started") {
        this.opened = true;
        ready.resolve();
        return;
      }
      event(packet);
    };
    const offer = await pc.createOffer();
    options.progress?.("network");
    check();
    await pc.setLocalDescription(offer);
    await gathered(pc, signal);
    check();
    const sdp = pc.localDescription?.sdp;
    if (!sdp) throw new LiveError("protocol");
    const result = await host.command(
      options.reconnect
        ? { type: "reconnect", id, sdp }
        : {
            type: "connect",
            id,
            locale,
            sdp,
            key: options.key,
          },
    );
    check();
    if (!result.ok) throw new LiveError(result.error);
    if (!result.sdp) throw new LiveError("protocol");
    options.progress?.("media");
    const abort = () => ready.resolve();
    signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, 18000);
    try {
      await pc.setRemoteDescription({ type: "answer", sdp: result.sdp });
      await ready.promise;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
    check();
    if (!this.opened || dc.readyState !== "open")
      throw new LiveError("connection");
    if (options.probe) return;
    if (context.state !== "running") throw new LiveError("playback");
    this.media = options.media;
    this.timer = setInterval(() => {
      if (this.closed) return;
      const remote = output();
      if (speaker.muted && remote < 0.025 && Date.now() > this.resumeAt)
        speaker.muted = false;
      const mic = this.mic;
      levels(
        mic?.track.enabled ? mic.meter.level() : 0,
        speaker.muted ? 0 : remote,
      );
    }, 45);
  }
  private utterance?: SpeechSynthesisUtterance;
  cancelReading() {
    if (this.utterance) {
      this.utterance = undefined;
      window.speechSynthesis.cancel();
    }
  }
  read(text: string, lang: string, finished: (ok: boolean) => void) {
    this.cancelReading();
    // Only the requested text can be played. Never forward it to another service.
    try {
      const voice = window.speechSynthesis
        .getVoices()
        .find(
          (v) =>
            v.localService && v.lang.toLowerCase().startsWith(lang.slice(0, 2)),
        );
      if (!voice) return finished(false);
      const u = (this.utterance = new SpeechSynthesisUtterance(text));
      u.voice = voice;
      u.lang = voice.lang;
      const done = (ok: boolean) => {
        if (this.utterance === u) {
          this.utterance = undefined;
          finished(ok);
        }
      };
      u.onend = () => done(true);
      u.onerror = () => done(false);
      window.speechSynthesis.speak(u);
    } catch {
      this.utterance = undefined;
      finished(false);
    }
  }
  // Keep the negotiated audio sender, never the capture device. A late
  // getUserMedia result belongs only to the request that asked for it.
  async prepareMicrophone(signal: AbortSignal) {
    const { context, pc, input } = this;
    if (!pc || !context || !input || this.closed || signal.aborted || this.mic)
      throw new LiveError("cancelled");
    const epoch = ++this.captureEpoch;
    const current = () =>
      epoch === this.captureEpoch && !this.closed && !signal.aborted;
    const stream = await microphone(input.device, signal, {
      fallbackToDefault: false,
    }).catch(() => {
      throw new LiveError("device");
    });
    try {
      if (!current()) throw new LiveError("cancelled");
      const [track] = stream.getAudioTracks();
      if (track?.readyState !== "live") throw new LiveError("device");
      track.enabled = false;
      this.mic = { stream, track, meter: meter(context, stream) };
      track.onended = () => {
        if (this.mic?.track !== track) return;
        this.releaseMicrophone();
        input.failed("device");
      };
      if (this.audioSender) await this.audioSender.replaceTrack(track);
      else this.audioSender = pc.addTrack(track, stream);
      if (!current()) throw new LiveError("cancelled");
    } catch (error) {
      if (this.mic?.stream === stream) this.releaseMicrophone();
      else stream.getTracks().forEach((t) => t.stop());
      throw error;
    }
  }
  enableMicrophone() {
    const track = this.mic?.track;
    if (this.closed || track?.readyState !== "live") return false;
    track.enabled = true;
    return true;
  }
  releaseMicrophone() {
    this.captureEpoch++;
    const mic = this.mic;
    this.mic = undefined;
    if (!mic) return;
    mic.track.onended = null;
    mic.stream.getTracks().forEach((track) => track.stop());
    mic.meter.disconnect();
    void this.audioSender?.replaceTrack(null).catch(() => {});
  }
  silence() {
    if (this.speaker) {
      this.speaker.muted = true;
      this.resumeAt = Date.now() + 260;
    }
  }
  send(value: LivePacket) {
    const channel = this.channel;
    if (
      this.closed ||
      !this.opened ||
      !channel ||
      channel.readyState !== "open" ||
      channel.bufferedAmount > 524288
    )
      return false;
    try {
      channel.send(
        JSON.stringify({
          ...value,
          event_id: value.event_id ?? crypto.randomUUID(),
        }),
      );
      return true;
    } catch {
      return false;
    }
  }
  async video(png: string | null) {
    const transceiver = this.videoSender;
    if (!png) {
      this.frameEpoch++;
      this.mediaCheck = this.lastProgress = this.lastSent = 0;
      this.videoHealth = undefined;
      this.picture?.stop();
      this.picture = undefined;
      if (this.canvas) {
        this.canvas.width = 0;
        this.canvas = undefined;
      }
      await transceiver?.sender.replaceTrack(null).catch(() => {});
      return true;
    }
    if (
      !transceiver ||
      transceiver.currentDirection !== "sendonly" ||
      this.closed ||
      png.length > 30_000_000
    ) {
      this.health("unavailable");
      return false;
    }
    const epoch = this.frameEpoch;
    const image = new Image();
    image.src = png.startsWith("data:image/jpeg;base64,")
      ? png
      : "data:image/png;base64," + png;
    await image.decode();
    if (epoch !== this.frameEpoch || this.closed) return false;
    const canvas = (this.canvas ??= document.createElement("canvas"));
    const factor = Math.min(1, 1440 / image.width, 1080 / image.height);
    const width = Math.max(2, 2 * Math.round((image.width * factor) / 2)),
      height = Math.max(2, 2 * Math.round((image.height * factor) / 2));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) return false;
    context.drawImage(image, 0, 0, width, height);
    if (!this.picture) {
      const [track] = canvas.captureStream(0).getVideoTracks();
      track.contentHint = "detail";
      this.picture = track;
      await transceiver.sender.replaceTrack(track);
      if (epoch !== this.frameEpoch || this.closed) return false;
    }
    (this.picture as CanvasCaptureMediaStreamTrack).requestFrame();
    this.checkVideo(transceiver.sender, this.picture);
    return true;
  }
  close() {
    this.cancelReading();
    if (this.closed) return;
    const pc = this.pc;
    this.releaseMicrophone();
    this.input = undefined;
    void this.video(null);
    if (this.speaker) {
      this.speaker.pause();
      this.speaker.srcObject = null;
      this.speaker = undefined;
    }
    if (this.context) void this.context.close().catch(() => {});
    clearInterval(this.timer);
    clearTimeout(this.disconnected);
    const draining = this.send({ type: "session.close" });
    this.closed = true;
    if (!pc) return;
    pc.getReceivers().forEach((r) => r.track.stop());
    if (draining) setTimeout(() => pc.close(), 15000);
    else pc.close();
  }
}
