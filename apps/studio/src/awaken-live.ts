import {
  type AwakenDetail,
  type AwakenSignal,
  type AwakenSpeech,
  type AwakenTrace,
  type AwakenPreferences,
  type AwakenFailure,
  type AwakenHost,
  type AwakenPhase,
  type AwakenReply,
} from "../../../packages/contracts/src/awaken.ts";
import { notices } from "./awaken-copy.ts";
import {
  LiveError,
  type LivePacket,
  type LiveTransport,
  type ConnectProgress,
} from "./awaken-rtc.ts";

export interface LiveLine {
  role: "selfme" | "user";
  text: string;
}
export type Approval = { type: "task"; text: string };
export interface LiveView {
  phase: AwakenPhase;
  progress?: ConnectProgress;
  started: number;
  muted: boolean;
  lines: LiveLine[];
  heard: boolean;
  replied: boolean;
  sharing: boolean;
  pending?: Approval;
  notice?:
    | AwakenFailure
    | "voiceLost"
    | "speechIncomplete"
    | "interrupted"
    | "draft"
    | "draftBlocked"
    | "chatChanged"
    | "uncertain"
    | "interruptedAfterInput"
    | "stalled"
    | "handoff"
    | "manualAccess";
  actions: number;
  idleSeconds?: number;
}
interface Hooks {
  render: (view: LiveView) => void;
  ended: (reason: AwakenFailure | undefined, view: LiveView) => void;
  reveal: () => void;
  destination: () => string;
  insert: (text: string) => boolean;
}

const denied = {
  status: "denied",
};
const blocked = {
  status: "blocked",
};
const record = (value: unknown): LivePacket =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as LivePacket)
    : {};
export function liveFailure(error: unknown): AwakenFailure {
  const code = record(error).code;
  if (typeof code !== "string") return "protocol";
  if (/billing|quota|credit/.test(code)) return "quota";
  if (/permission|model_not_found|unauthorized/.test(code)) return "access";
  if (/invalid_api_key|authentication/.test(code)) return "invalid";
  if (/rate_limit|overload/.test(code)) return "busy";
  if (/duration|session_expired/.test(code)) return "limit";
  if (/timeout/.test(code)) return "timeout";
  return "protocol";
}
// Only timeline evidence is used here. No text is parsed into instructions.
const micQuietMs = 1850;
const delayedPacketMs = 1550;
const liveTickMs = 200;
const pauseMs = 1000;
export class AwakenLive {
  readonly id = crypto.randomUUID();
  readonly meter = { listen: false, level: 0, active: false };
  readonly state: LiveView = {
    phase: "connecting",
    muted: false,
    started: 0,
    lines: [],
    heard: false,
    replied: false,
    actions: 0,
    sharing: false,
  };
  private abort = new AbortController();
  private unsubscribe?: () => void;
  private timer?: ReturnType<typeof setInterval>;
  private timeout?: ReturnType<typeof setTimeout>;
  private frameTimer?: ReturnType<typeof setTimeout>;
  private mediaEpoch = 0;
  private publishedLevel = 0;
  private lastMeter = 0;
  private desktop = false;
  private visual = false;
  private visualTurn?: string;
  private inputDispatched = false;
  private oversize = false;
  private voiceTimer?: ReturnType<typeof setTimeout>;
  private prepareTimer?: ReturnType<typeof setTimeout>;
  private utterance = "";
  private speechBreaks: number[] = [];
  private speechPlan?: AwakenSpeech;
  private planTimer?: ReturnType<typeof setTimeout>;
  private plannedVoiceAt = 0;
  private revokeSpeechPlan() {
    clearTimeout(this.planTimer);
    const plan = this.speechPlan;
    this.speechPlan = undefined;
    if (!plan) return;
    void this.host
      .command({
        type: "cancelVisual",
        id: this.id,
        turn: plan.turn,
        replacing: true,
      })
      .catch(() => this.end("connection"));
  }
  private resetSpeech() {
    clearTimeout(this.planTimer);
    this.speechPlan = undefined;
    this.following = undefined;
    this.speechBreaks = [];
    this.plannedVoiceAt = 0;
    this.utterance = "";
    this.transcriptStart = -1;
    this.tailDeadline = 0;
    this.oversize = false;
  }
  private speechEnd = -1;
  // Compare elapsed durations only: the mic and Live have different clocks.
  private voiceStart = 0;
  // A second microphone interval can already be streaming while the
  // first one's last packets are in flight. Never add it to the first
  // interval's duration just because its transcript is not here yet.
  private following?: { previousEnd: number; start: number };
  private get voiceEnd() {
    const next = this.following;
    if (!next) return this.lastVoice;
    // Matching durations alone cannot tell a pause inside one sentence
    // from a new request. Require a Live boundary for a short gap.
    const delegated =
      this.clientDelegationAt > 0 &&
      this.clientDelegationAt >= this.voiceStart &&
      this.delegatedThrough >= 0 &&
      this.speechEnd <= this.delegatedThrough + 350;
    if (next.start - next.previousEnd < micQuietMs && !delegated)
      return this.lastVoice;
    return next.previousEnd;
  }
  private transcriptStart = -1;
  // A long measured audio tail may still be in transit when Live announces
  // a boundary. Do not send the beginning of that utterance as a command.
  private tailDeadline = 0;
  private waitForNewSpeech = false;
  private readonly voiceEvents = new Set<string>();
  private clientDelegationAt = 0;
  private delegatedThrough = -1;
  private spokenAt = 0;
  private lastRequest = "";
  private checkOnResume = false;
  private previewTurn?: string;
  private awaitingAnswer = false;
  private cancelVisual(replacing = false) {
    clearTimeout(this.voiceTimer);
    clearTimeout(this.prepareTimer);
    this.revokeSpeechPlan();
    this.resetSpeech();
    if (!replacing) this.voiceStart = 0;
    const turn = this.visualTurn;
    this.visualTurn = undefined;
    if (!turn) return;
    this.acting = this.processing = false;
    void this.host
      .command({ type: "cancelVisual", id: this.id, turn, replacing })
      .catch(() => this.end("connection"));
  }
  private lang = 0;
  private paused = false;
  private openingMic?: AbortController;
  private micUnavailable = false;
  private voiceOffline = false;
  private initialDevice = "";
  private readonly updates = new Set<string>();
  private reading = false;
  private acting = false;
  private taskStarted = 0;
  private trace(
    action: AwakenTrace["action"],
    result: AwakenTrace["result"],
    started?: number,
  ) {
    if (!this.desktop || this.done) return;
    void this.host
      .command({
        type: "trace",
        id: this.id,
        action,
        result,
        ...(started
          ? { ms: Math.min(3600000, Math.max(0, Date.now() - started)) }
          : {}),
      })
      .catch(() => {});
  }
  private typed = false;
  private text = "";
  private turn = 0;
  private draftDestination?: string;
  private lastInteraction = Date.now();
  private lastVoice = 0;
  private lastOutput = 0;
  private pendingSince = 0;
  private speechTicks = 0;
  private hasRequest = false;
  private lastPhase = "";
  private epoch = 0;
  private approve?: (allow: boolean) => void;
  private delegations = new Map<string, number>();
  private processing = false;
  private cancelOnSpeech = false;
  private get done() {
    return this.abort.signal.aborted;
  }
  constructor(
    private readonly host: AwakenHost,
    private link: LiveTransport,
    private readonly hooks: Hooks,
  ) {}
  control(signal: AwakenSignal) {
    if (this.done) return;
    if (typeof signal === "object") {
      if (signal.type === "type") return this.type(signal.text);
      if (signal.turn !== this.visualTurn || this.paused) return;
      this.acting = signal.acting;
      if (signal.attempted || signal.performed) this.inputDispatched = true;
      if (signal.performed) {
        this.state.actions++;
      }
      this.pendingSince = this.lastInteraction = Date.now();
      return this.render();
    }
    switch (signal) {
      case "toggleMute":
        return this.toggleMute();
      case "interrupt":
        return this.interrupt();
      case "stay":
        return this.stay();
      case "pause":
        return this.pause();
      case "resume":
        return this.resume();
      case "insert":
        return this.answer(true);
      case "dismiss":
        this.text = "";
        this.state.notice = undefined;
        if (this.state.pending) this.answer(false);
        this.render();
        return;
      case "open":
        return this.hooks.reveal();
      default:
        return this.end(
          signal === "locked"
            ? "locked"
            : signal === "lost"
              ? "connection"
              : undefined,
        );
    }
  }
  private pause(handoff: "manualAccess" | "handoff" | false = false) {
    if (this.paused || !this.state.started) return;
    this.paused = true;
    this.checkOnResume = !!(handoff && this.visual && this.lastRequest);
    this.invalidate();
    this.releaseMicrophone();
    this.link.silence();
    if (!this.state.muted) this.send({ type: "session.input_audio.mute" });
    this.clearVideo();
    this.instructions(
      "Paused. No input or video. Drop pending tool calls and speech.",
    );
    this.state.notice = handoff || undefined;
    if (handoff) this.trace("handoff", "protected");
    this.stay();
  }
  private resume() {
    if (!this.paused || !this.state.started) return;
    // Consume the check once, before reopening either input source. A manual
    // pause, stop or disconnection must never resubmit the preceding request.
    const check = this.checkOnResume && !this.voiceOffline;
    this.checkOnResume = false;
    this.paused = false;
    this.state.notice = this.voiceOffline ? "voiceLost" : undefined;
    this.lastOutput = 0;
    this.turn++;
    this.stay();
    if (!this.state.muted) void this.openMicrophone();
    this.instructions(
      "Use only new frames. All earlier tool calls remain cancelled. Wait for a new user instruction.",
    );
    if (check) {
      this.hasRequest = true;
      this.taskStarted = this.pendingSince = Date.now();
      void this.submitVisual(this.lastRequest, true);
    }
    this.trace("resume", "started");
    this.watchFront();
  }
  detail(): AwakenDetail {
    const v = this.state,
      base: AwakenDetail = {
        turn: this.turn,
        awaitingAnswer: this.awaitingAnswer || undefined,
        microphone: this.voiceOffline
          ? this.openingMic
            ? "reconnecting"
            : "offline"
          : this.openingMic
            ? "opening"
            : this.micUnavailable
              ? "unavailable"
              : undefined,
        working: !!(
          this.awaitingAnswer ||
          this.pendingSince ||
          this.processing ||
          this.reading ||
          v.pending
        ),
        listening:
          !v.muted && !this.paused && Date.now() - this.lastVoice < 460,
      };
    if (v.idleSeconds)
      return {
        ...base,
        action: "stay",
        text: this.lang
          ? "Awaken will close in " + v.idleSeconds + "s."
          : v.idleSeconds + " 秒后将自动结束觉醒。",
      };
    if (v.pending?.type === "task")
      return { ...base, text: v.pending.text, action: "draft" };
    if (v.notice && v.notice !== "interrupted")
      return {
        ...base,
        text: notices[v.notice][this.lang],
        action: this.paused ? "resume" : undefined,
      };
    return { ...base, text: this.text || undefined };
  }
  async start(
    locale: "zh-CN" | "en",
    device: string,
    key?: string,
    desktop = true,
    preferences?: AwakenPreferences,
  ) {
    this.lang = locale === "en" ? 1 : 0;
    if (this.done || this.unsubscribe) return;
    this.unsubscribe = this.host.subscribe(({ id, signal }) => {
      if (this.id !== id || this.done) return;
      this.control(signal);
    });
    this.state.progress = "permission";
    this.render();
    this.timeout = setTimeout(() => this.end("timeout"), 85000);
    try {
      const begin = await this.host.command({
        type: "begin",
        id: this.id,
        ...(desktop
          ? {
              mode: "desktop" as const,
              ...(preferences ? { preferences } : {}),
            }
          : {}),
      });
      if (!begin.ok) throw new LiveError(begin.error);
      if (this.done) return;
      this.initialDevice = device;
      const initial = this.link;
      const current = () =>
        !this.done && this.link === initial && !this.voiceOffline;
      await initial.start({
        locale,
        device,
        key,
        host: this.host,
        id: this.id,
        signal: this.abort.signal,
        progress: (stage) => {
          this.state.progress = stage;
          this.render();
        },
        media: (result) => {
          if (current()) this.trace("screen", result);
        },
        levels: (input, output) => {
          if (current()) this.levels(input, output);
        },
        event: (e) => {
          if (current()) this.event(e);
        },
        transport: (result) => {
          if (current()) this.trace("transport", result);
        },
        failed: (error) => {
          if (current()) this.transportFailed(error);
        },
      });
      if (this.done) return;
      const saved = await this.host.command({ type: "ready", id: this.id });
      if (!saved.ok) throw new LiveError(saved.error);
      if (this.done) return;
      clearTimeout(this.timeout);
      this.state.started = this.lastInteraction = Date.now();
      this.state.progress = undefined;
      this.desktop = desktop && !!saved.desktop;
      this.visual = this.desktop && !!saved.visual;
      if (!this.visual) throw new LiveError("protocol");
      if (!this.link.enableMicrophone()) throw new LiveError("device");
      this.trace("connection", "started");
      // Once Awaken is actually live, connect while the user is orienting.
      // This has no user payload and makes no prediction or desktop request.
      this.prepareVisual(false);
      this.watchFront();
      this.timer = setInterval(() => this.tick(), 250);
      this.render();
    } catch (error) {
      this.end(error instanceof LiveError ? error.code : "connection");
    }
  }
  private transportFailed(error: AwakenFailure) {
    if (this.done || this.voiceOffline) return;
    if (error === "device" && this.state.started) return this.turnMicOff(true);
    if (
      !this.visual ||
      !this.state.started ||
      error !== "connection" ||
      !this.link.replacement
    )
      return this.end(error);
    // A dead media peer cannot carry an interruption. Stop pending input
    // immediately. Keep local text control, never replay the last request.
    this.trace("transport", "connection");
    this.voiceOffline = true;
    this.state.muted = true;
    if (!this.paused) this.invalidate();
    this.releaseMicrophone();
    this.clearVideo();
    this.link.close();
    if (!this.paused) this.state.notice = "voiceLost";
    this.render();
  }
  private async reconnectVoice(signal: AbortSignal) {
    const next = this.link.replacement?.();
    if (!next) throw new LiveError("connection");
    const current = () =>
      !this.done && this.link === next && !this.voiceOffline;
    const abandon = () => next.close();
    signal.addEventListener("abort", abandon, { once: true });
    this.trace("reconnect", "started");
    let failure: AwakenFailure | undefined;
    try {
      await next.start({
        reconnect: true,
        id: this.id,
        host: this.host,
        locale: this.lang ? "en" : "zh-CN",
        device: this.initialDevice,
        signal,
        media: (result) => {
          if (current()) this.trace("screen", result);
        },
        levels: (input, output) => {
          if (current()) this.levels(input, output);
        },
        event: (e) => {
          if (current()) this.event(e);
          else if (e.type === "error") failure = liveFailure(e.error);
        },
        transport: (result) => {
          if (current()) this.trace("transport", result);
        },
        failed: (error) => {
          if (current()) this.transportFailed(error);
          else failure = error;
        },
      });
      if (failure) throw new LiveError(failure);
      if (signal.aborted || this.done || this.paused)
        throw new LiveError("cancelled");
      if (!next.enableMicrophone()) throw new LiveError("device");
      this.link = next;
      this.voiceOffline = false;
      this.clientDelegationAt = 0;
      this.speechEnd = this.delegatedThrough = -1;
      this.waitForNewSpeech = false;
      this.voiceEvents.clear();
      this.updates.clear();
      this.delegations.clear();
      this.state.muted = false;
      if (this.state.notice === "voiceLost") this.state.notice = undefined;
      this.trace("reconnect", "done");
      this.prepareVisual(false);
      this.watchFront();
    } catch (e) {
      next.close();
      this.trace("reconnect", signal.aborted ? "cancelled" : "connection");
      throw e;
    } finally {
      signal.removeEventListener("abort", abandon);
    }
  }
  end(reason?: AwakenFailure) {
    if (this.done) return;
    this.trace(
      "connection",
      reason === "microphone"
        ? "device"
        : reason === "storage"
          ? "unavailable"
          : (reason ?? "done"),
    );
    this.cancelVisual();
    this.lastRequest = "";
    this.abort.abort();
    this.openingMic?.abort();
    this.openingMic = undefined;
    this.unsubscribe?.();
    this.approve?.(false);
    clearInterval(this.timer);
    clearTimeout(this.timeout);
    clearTimeout(this.frameTimer);
    this.mediaEpoch++;
    this.link.cancelReading?.();
    this.link.close();
    void this.host.command({ type: "stop", id: this.id }).catch(() => {});
    this.state.pending = undefined;
    this.state.sharing = false;
    this.text = "";
    this.state.lines = [];
    this.delegations.clear();
    this.voiceEvents.clear();
    this.hooks.ended(reason, { ...this.state });
  }
  private send(event: LivePacket) {
    if (this.done || this.voiceOffline) return false;
    if (
      this.visual &&
      (event.type === "session.thinking.append" ||
        event.type === "session.instructions.append")
    ) {
      const id = crypto.randomUUID();
      this.updates.add(id);
      if (this.updates.size > 128)
        this.updates.delete(this.updates.values().next().value!);
      event = { ...event, event_id: id };
    }
    if (this.link.send(event)) return true;
    this.transportFailed("connection");
    return false;
  }
  private instructions(content: string) {
    if (this.state.started)
      this.send({
        type: "session.instructions.append",
        delegation_id: null,
        content,
      });
  }
  private phase(): AwakenPhase {
    const v = this.state;
    if (!v.started) return "connecting";
    if (this.paused) return "paused";
    if (this.desktop && this.acting && this.hasRequest) return "acting";
    if (v.pending) return "confirm";
    const now = Date.now();
    if (!v.muted && now - this.lastVoice < 460) return "listening";
    if (
      this.reading ||
      (!this.desktop && !this.typed && now - this.lastOutput < 510)
    )
      return "speaking";
    if (this.pendingSince || this.processing) return "thinking";
    if (v.muted) return "muted";
    return this.desktop ? "sharing" : v.sharing ? "sharing" : "listening";
  }
  private render() {
    if (this.done) return;
    const v = this.state;
    v.phase = this.phase();
    this.meter.listen = !!this.detail().listening;
    this.meter.active = !!this.detail().working;
    this.hooks.render({ ...v });
    const key = JSON.stringify([v.phase, v.muted, v.sharing, this.detail()]);
    if (v.started && key !== this.lastPhase) {
      this.lastPhase = key;
      this.publishLevel();
    }
  }
  private publishLevel() {
    const { phase, muted, sharing } = this.state;
    this.lastMeter = Date.now();
    this.publishedLevel = this.meter.level;
    void this.host
      .command({
        type: "phase",
        phase,
        muted,
        sharing,
        id: this.id,
        level: this.publishedLevel,
        detail: this.detail(),
      })
      .then((r) => {
        if (!r.ok) this.end(r.error);
      })
      .catch(() => this.end("connection"));
  }
  private tick() {
    const now = Date.now(),
      v = this.state;
    const remaining = Math.ceil((this.lastInteraction + 180000 - now) / 1000);
    if (remaining <= 0) return this.end("timeout");
    if (now - v.started >= 3595000) return this.end("limit");
    if (
      this.pendingSince &&
      now - this.pendingSince > (this.visual ? 36000 : 25000) &&
      !v.pending
    ) {
      this.trace("response", "stalled", this.pendingSince);
      const partial = this.visualTurn && this.inputDispatched;
      this.invalidate();
      v.notice = partial ? "interruptedAfterInput" : "stalled";
      this.render();
    }
    const idle = remaining <= 30 ? remaining : undefined;
    if (idle !== v.idleSeconds || v.phase !== this.phase()) {
      if (!v.idleSeconds && idle) this.hooks.reveal();
      v.idleSeconds = idle;
      this.render();
    }
  }
  stay() {
    this.lastInteraction = Date.now();
    this.state.idleSeconds = undefined;
    this.render();
  }
  private levels(input: number, output: number) {
    if (this.done || !this.state.started) return;
    const now = Date.now();
    if (this.paused) return;
    if (this.state.muted) input = 0;
    this.meter.level = input;
    if (
      now - this.lastMeter > 105 &&
      Math.abs(input - this.publishedLevel) > 0.055
    )
      this.publishLevel();
    this.speechTicks =
      input > 0.22 && !this.state.muted ? this.speechTicks + 1 : 0;
    if (this.speechTicks === 3) {
      if (
        this.utterance &&
        !this.following &&
        this.voiceStart &&
        this.transcriptStart >= 0 &&
        now - this.lastVoice >= pauseMs
      ) {
        this.following = { previousEnd: this.lastVoice, start: now };
      }
      // Unrelated sound cannot cancel an active desktop request. A short
      // pause only invalidates an uncommitted read of the current interval.
      if (!this.following) this.revokeSpeechPlan();
      this.waitForNewSpeech = false;
      if (!this.voiceStart || (!this.utterance && now - this.lastVoice > 1600))
        this.voiceStart = now;
      // Prepare only the connection while the user is speaking. No model
      // request or speculative input is sent on audio level alone.
      if (
        this.visual &&
        !this.paused &&
        !this.utterance &&
        now - this.lastVoice > 420
      )
        this.prepareVisual(false);
      // A new utterance can be detected before the first transcript token.
      // Room noise and keyboard taps are not instructions. Only a real
      // transcript, user input or an explicit stop may cancel desktop work.
      if (!this.desktop && this.cancelOnSpeech && now - this.lastVoice > 420)
        this.invalidate();
      this.lastVoice = now;
    } else if (this.speechTicks > 3) this.lastVoice = now;
    if (!this.desktop && output > 0.028 && !this.typed) {
      this.lastOutput = now;
      if (this.state.heard && !this.state.replied) {
        this.state.replied = true;
        this.render();
      }
    }
    if (this.state.phase !== this.phase()) this.render();
  }
  toggleMute() {
    if (this.paused || !this.state.started || this.done) return;
    if (this.openingMic || !this.state.muted) this.turnMicOff(false);
    else void this.openMicrophone();
  }
  private releaseMicrophone() {
    this.openingMic?.abort();
    this.openingMic = undefined;
    if (this.visual && this.voiceStart > 0) this.waitForNewSpeech = true;
    this.link.releaseMicrophone();
    this.meter.level = this.speechTicks = this.voiceStart = this.lastVoice = 0;
  }
  private turnMicOff(unavailable: boolean) {
    const listening = !this.state.muted;
    this.state.muted = true;
    this.micUnavailable = unavailable;
    if (this.visual && this.utterance) this.interrupt();
    this.releaseMicrophone();
    this.trace("microphone", unavailable ? "unavailable" : "cancelled");
    if (listening) this.send({ type: "session.input_audio.mute" });
    this.stay();
  }
  private async openMicrophone() {
    // Keep speech blocked until the requested device is actually connected.
    // Closing the mic, handing off and ending the session all cancel this attempt.
    const attempt = (this.openingMic = new AbortController());
    const { signal } = attempt;
    this.state.muted = true;
    this.micUnavailable = false;
    const timeout = setTimeout(
      () => this.turnMicOff(true),
      this.voiceOffline ? 25000 : 10000,
    );
    signal.addEventListener("abort", () => clearTimeout(timeout), {
      once: true,
    });
    this.stay();
    try {
      const permission = await this.host.command({ type: "microphone" });
      if (signal.aborted) return;
      if (!permission.ok || !permission.microphone)
        throw new LiveError("microphone");
      if (this.voiceOffline) {
        await this.reconnectVoice(signal);
        if (!signal.aborted) {
          this.openingMic = undefined;
          this.stay();
        }
        return;
      }
      await this.link.prepareMicrophone(signal);
      if (signal.aborted) return;
      if (!this.link.enableMicrophone()) throw new LiveError("device");
      this.openingMic = undefined;
      this.state.muted = false;
      this.trace("microphone", "started");
      this.send({ type: "session.input_audio.unmute" });
      this.stay();
    } catch {
      if (!signal.aborted) this.turnMicOff(true);
    } finally {
      clearTimeout(timeout);
    }
  }
  private invalidate(next?: "speech" | "text") {
    const replacing = next !== undefined;
    // Only an immediate follow-up in the same chat can refer to a visible
    // preview. The model decides between accepting, revising and changing topic.
    this.previewTurn =
      replacing &&
      this.state.pending &&
      this.draftDestination === this.hooks.destination()
        ? this.visualTurn
        : undefined;
    // An explicit stop or text correction can precede the first transcript
    // packet. The first packet of a *new* voice turn keeps its own interval.
    if (
      this.visual &&
      next !== "speech" &&
      (this.voiceStart > 0 || this.tailDeadline)
    )
      this.waitForNewSpeech = true;
    this.epoch++;
    if (next !== "speech" || this.utterance) {
      this.clientDelegationAt = 0;
      this.delegatedThrough = -1;
    }
    this.awaitingAnswer = false;
    if (this.visual) this.cancelVisual(replacing);
    if (this.reading) {
      this.reading = false;
      this.link.cancelReading?.();
    }
    this.taskStarted = 0;
    this.turn++;
    this.text = "";
    this.typed = false;
    this.cancelOnSpeech = false;
    this.pendingSince = 0;
    this.hasRequest = false;
    this.approve?.(false);
  }
  interrupt() {
    if (!this.state.started || this.done) return;
    this.checkOnResume = false;
    this.trace("stop", "cancelled");
    // Speech may already have superseded the last turn. End its retained
    // question and retract the pointer even if there is no active turn id.
    if (this.visual && !this.visualTurn) {
      void this.host
        .command({ type: "stopVisual", id: this.id })
        .catch(() => this.end("connection"));
    }
    this.invalidate();
    this.link.silence();
    this.lastOutput = 0;
    this.lastInteraction = Date.now();
    this.instructions(
      "The user stopped the current request. Drop all pending actions. Do not continue until a new user instruction.",
    );
    this.state.notice = "interrupted";
    this.render();
  }
  type(text: string) {
    text = text.trim();
    if (
      this.paused ||
      !text ||
      text.length > 4000 ||
      this.done ||
      !this.state.started
    )
      return;
    this.invalidate("text");
    this.link.silence();
    this.voiceStart = 0;
    this.trace("text", "started");
    this.typed = true;
    this.hasRequest = true;
    this.draftDestination = this.hooks.destination();
    this.taskStarted = this.pendingSince = this.lastInteraction = Date.now();
    this.state.notice = undefined;
    this.line("user", text, true);
    this.render();
    void this.submitVisual(text);
  }
  private line(role: LiveLine["role"], text: string, fresh = false) {
    const lines = this.state.lines.slice(-59);
    const last = lines.at(-1);
    if (!fresh && last?.role === role)
      lines[lines.length - 1] = { role, text: (last.text + text).slice(-6000) };
    else lines.push({ role, text: text.slice(-6000) });
    this.state.lines = lines;
  }
  // Delegation has only a timestamp. It is a timing hint, never a second
  // copy of a request. Fragments arriving before or after it form one turn.
  private visualEvent(e: LivePacket, now: number) {
    if (e.type === "session.delegation.created") {
      const id = record(e.delegation).id;
      if (typeof id !== "string" || !id || this.delegations.has(id)) return;
      if (this.delegations.size >= 256)
        this.delegations.delete(this.delegations.keys().next().value!);
      this.delegations.set(id, this.epoch);
      this.send({
        type: "session.thinking.append",
        delegation_id: id,
        content: "",
      });
      // Acknowledge the old handoff but never apply its timing to the
      // next microphone interval, even when speech restarts immediately.
      if (this.state.muted || this.waitForNewSpeech || this.voiceOffline)
        return;
      const offset = e.offset_ms ?? record(e.delegation).offset_ms;
      // A delegation can arrive after a correction or after typed input.
      // Its audio clock is a boundary hint, not a new command.
      if (
        typeof offset === "number" &&
        offset >= 0 &&
        this.speechEnd >= 0 &&
        offset + 350 < this.speechEnd
      )
        return;
      this.delegatedThrough =
        typeof offset === "number" ? offset : this.speechEnd;
      this.trace(
        "delegation",
        "done",
        this.utterance ? this.spokenAt : undefined,
      );
      this.clientDelegationAt = now;
      if (this.utterance) this.scheduleVoice();
      return;
    }
    if (
      this.state.muted ||
      e.type !== "session.input_transcript.delta" ||
      typeof e.delta !== "string" ||
      !e.delta
    )
      return;
    // Event IDs, never the words, identify duplicates. Repeating a word on
    // purpose is valid and may be a new instruction.
    if (typeof e.event_id === "string" && e.event_id) {
      if (this.voiceEvents.has(e.event_id)) return;
      this.voiceEvents.add(e.event_id);
      if (this.voiceEvents.size > 512)
        this.voiceEvents.delete(this.voiceEvents.values().next().value!);
    }
    if (typeof e.end_ms === "number") {
      if (e.end_ms < this.speechEnd) {
        this.trace("speechFragment", "stale");
        return;
      }
      // A newer stretch of audio invalidates the previous timing hint.
      // Do not let a late delegation shorten every subsequent fragment.
      if (this.delegatedThrough >= 0 && e.end_ms > this.delegatedThrough + 350)
        this.clientDelegationAt = 0;
      // Keep the original text, including its spaces. Tell the model about
      // pauses when another utterance overtakes a slow response. A pause
      // never classifies a correction or starts a command on its own.
      if (
        this.utterance &&
        this.transcriptStart >= 0 &&
        this.speechEnd >= 0 &&
        typeof e.start_ms === "number" &&
        // Live quantizes the transcript independently of the local meter.
        // A one-tick tolerance here only adds a pause hint to the model.
        e.start_ms - this.speechEnd >= pauseMs - liveTickMs
      ) {
        if (this.speechBreaks.length < 64)
          this.speechBreaks.push(this.utterance.trimStart().length);
        if (this.following) {
          this.voiceStart = this.following.start;
          this.following = undefined;
          this.transcriptStart = e.start_ms;
          this.tailDeadline = 0;
        }
      }
      this.speechEnd = e.end_ms;
    }
    if (typeof e.end_ms !== "number") this.transcriptStart = -1;
    if (this.waitForNewSpeech) {
      this.trace("speechFragment", "stale");
      return;
    }
    // Punctuation often arrives as its own event after a delegation.
    // It must not abort a pending click or become an independent request.
    if (!this.utterance && !/[\p{L}\p{N}\p{S}]/u.test(e.delta)) {
      this.trace("speechFragment", "cancelled");
      return;
    }
    if (!this.utterance) {
      // The first transcript packet preempts input immediately. No
      // recognition of commands, corrections, dictated words or language.
      this.invalidate("speech");
      if (
        typeof e.start_ms === "number" &&
        typeof e.end_ms === "number" &&
        e.start_ms >= 0 &&
        e.end_ms >= e.start_ms
      )
        this.transcriptStart = e.start_ms;
      this.trace("voice", "started");
      this.prepareVisual(false);
      this.draftDestination = this.hooks.destination();
      this.taskStarted = now;
    }
    // Do not silently truncate the user or execute a partial request.
    if (this.utterance.length + e.delta.length > 4000) this.oversize = true;
    this.utterance = (this.utterance + e.delta).slice(0, 4000);
    if (
      this.speechPlan &&
      (this.oversize || this.speechPlan.text !== this.utterance.trim())
    )
      this.revokeSpeechPlan();
    this.state.heard = true;
    this.state.notice = undefined;
    this.hasRequest = true;
    this.spokenAt = this.lastInteraction = this.pendingSince = now;
    this.render();
    this.scheduleVoice();
  }
  private prepareVisual(observe: boolean, speech?: AwakenSpeech) {
    if (!this.visual || this.done || this.paused || this.state.muted) return;
    void this.host
      .command({
        type: "prepareVisual",
        id: this.id,
        observe,
        ...(speech ? { speech } : {}),
      })
      .catch(() => {});
  }
  private revision(): AwakenSpeech {
    return {
      turn: crypto.randomUUID(),
      text: this.utterance.trim(),
      ...(this.speechBreaks.length ? { breaks: [...this.speechBreaks] } : {}),
    };
  }
  private scheduleVoice() {
    clearTimeout(this.voiceTimer);
    clearTimeout(this.planTimer);
    clearTimeout(this.prepareTimer);
    const now = Date.now(),
      elapsed = now - this.spokenAt;
    const voiceAt = this.voiceEnd;
    const audioMs = voiceAt - this.voiceStart;
    const transcriptMs = this.speechEnd - this.transcriptStart;
    const measured =
      this.voiceStart > 0 &&
      this.transcriptStart >= 0 &&
      this.voiceEnd >= this.voiceStart;
    // Live's request for help and its text deltas share an audio clock,
    // but the request can include trailing silence. An offset difference
    // alone is neither proof of lost words nor proof the text is complete.
    const hasBoundary = this.clientDelegationAt > 0;
    const gap =
      hasBoundary && this.speechEnd >= 0
        ? this.delegatedThrough - this.speechEnd
        : 0;
    const ahead = gap > 350;
    const sameEnd =
      measured &&
      this.delegatedThrough === this.speechEnd &&
      this.clientDelegationAt >= this.voiceStart;
    const behind = measured && audioMs > transcriptMs + 750;
    const distorted =
      measured && transcriptMs - audioMs > Math.max(2500, audioMs * 0.6);
    // Reserve the long missing-audio timer for corroborating duration
    // evidence. An early boundary can also race a delayed final delta.
    const missingTail =
      measured && audioMs - transcriptMs > Math.max(1800, audioMs * 0.3);
    const covered =
      measured &&
      audioMs >= 900 &&
      transcriptMs >= audioMs &&
      transcriptMs <= audioMs + 600;
    // When both elapsed time and the quiet mic account for the offset,
    // allow one Live packet of timestamp jitter. Coalesced or reordered
    // events instead get an extra settle interval for the remaining words.
    const silence =
      measured &&
      ahead &&
      !behind &&
      this.clientDelegationAt - voiceAt >= gap &&
      (this.clientDelegationAt - this.spokenAt + liveTickMs >= gap ||
        (this.clientDelegationAt - this.spokenAt >= liveTickMs &&
          this.clientDelegationAt - voiceAt >= micQuietMs));
    const delegated =
      hasBoundary &&
      (ahead
        ? silence
        : this.clientDelegationAt >= this.spokenAt - 480 || sameEnd);
    const fast =
      (!this.tailDeadline || sameEnd) &&
      delegated &&
      !behind &&
      this.voiceEnd <= this.clientDelegationAt + 110;
    // Slow transcript delivery can include delayed trailing words, even
    // if a prefix appears to cover all measured speech. Start the model,
    // but leave time for those words before dispatching any effects.
    const delayed = measured && this.spokenAt - voiceAt > 700;
    const readyToPlan =
      measured && transcriptMs >= audioMs && transcriptMs - audioMs <= 600;
    const reordered = ahead && measured && !missingTail && !silence;
    const settle = Math.max(
      covered ? 600 : 1000,
      behind ? 1800 : 0,
      delayed || ahead ? delayedPacketMs : 0,
      reordered ? 2 * delayedPacketMs : 0,
    );
    const quiet = fast ? 290 : covered ? 1400 : micQuietMs;
    const wait = Math.max(
      15,
      (fast ? 150 : settle) - elapsed,
      silence ? this.clientDelegationAt + 150 - now : 0,
      quiet - (now - this.voiceEnd),
      missingTail && this.tailDeadline ? this.tailDeadline - now : 0,
    );
    const epoch = this.epoch;
    // Model planning overlaps the existing audio/packet waits. At most
    // one extra attempt per quiet interval, and no effects until commit.
    // Start a little earlier only if the transcript already covers the
    // measured speech. A trailing word still cancels this read-only plan.
    // The quiet and missing-packet deadlines above continue to gate input.
    const lead = Math.max(0, liveTickMs + 150 - elapsed, 700 - (now - voiceAt));
    if (
      !fast &&
      readyToPlan &&
      this.lastVoice === voiceAt &&
      !missingTail &&
      !this.oversize &&
      !this.speechPlan &&
      !this.tailDeadline &&
      this.plannedVoiceAt !== voiceAt &&
      wait - lead > 155
    ) {
      this.planTimer = setTimeout(() => {
        if (
          epoch !== this.epoch ||
          this.done ||
          this.paused ||
          this.state.muted ||
          this.lastVoice !== voiceAt ||
          !this.utterance ||
          this.oversize
        )
          return;
        this.plannedVoiceAt = voiceAt;
        this.speechPlan = this.revision();
        this.prepareVisual(true, this.speechPlan);
      }, lead);
    }
    this.prepareTimer = setTimeout(
      () => {
        if (
          epoch === this.epoch &&
          this.utterance &&
          !missingTail &&
          voiceAt === this.voiceEnd
        )
          this.prepareVisual(true);
      },
      Math.max(0, wait - 95),
    );
    this.voiceTimer = setTimeout(() => {
      if (epoch !== this.epoch || this.done || this.paused || !this.utterance)
        return;
      // Never issue a partial utterance just because the transcriber lagged.
      if (
        voiceAt !== this.voiceEnd ||
        Date.now() - this.voiceEnd < quiet ||
        (fast && this.voiceEnd > this.clientDelegationAt + 110)
      ) {
        this.scheduleVoice();
        return;
      }
      // Wait only after the normal settle timer has fired and a substantial
      // part of the measured speech is still missing. More packets reschedule
      // this timer immediately. A press of Stop cancels it like any other turn.
      if (missingTail && !this.tailDeadline) {
        this.tailDeadline = Date.now() + 10000;
        this.scheduleVoice();
        return;
      }
      if (this.tailDeadline) {
        // Under heavy packet loss the returned timeline can also stretch far
        // beyond the actual audio. Do not act on a truncated or stale prefix.
        if (!measured || missingTail || distorted) {
          this.trace("speechFragment", "timeout", this.spokenAt);
          this.invalidate();
          this.state.notice = "speechIncomplete";
          this.render();
          return;
        }
        this.tailDeadline = 0;
      }
      const text = this.utterance.trim();
      this.voiceStart =
        this.following?.previousEnd === voiceAt ? this.following.start : 0;
      this.clientDelegationAt = 0;
      this.delegatedThrough = -1;
      if (!text) {
        this.invalidate();
        this.render();
        return;
      }
      this.trace("voiceSettle", "done", this.spokenAt);
      if (this.voiceEnd && (measured || this.voiceEnd >= this.taskStarted))
        this.trace("voiceTail", "done", voiceAt);
      if (this.oversize) {
        this.invalidate();
        this.state.notice = "protocol";
        this.render();
        return;
      }
      const revision = this.speechPlan ?? this.revision();
      this.resetSpeech();
      this.line("user", text, true);
      void this.submitVisual(text, false, revision);
    }, wait);
  }
  private async submitVisual(
    text: string,
    recheck = false,
    speech?: AwakenSpeech,
  ) {
    const previewTurn = this.previewTurn;
    this.previewTurn = undefined;
    const turn = (this.visualTurn = speech?.turn ?? crypto.randomUUID());
    this.inputDispatched = false;
    this.lastRequest = text;
    this.processing = true;
    this.render();
    const current = () =>
      !this.done && !this.paused && this.visualTurn === turn;
    const result = await this.host
      .command({
        type: "visual",
        id: this.id,
        turn,
        text,
        recheck,
        ...(previewTurn && !recheck ? { previewTurn } : {}),
        ...(speech
          ? {
              spoken: true,
              ...(speech.breaks ? { breaks: speech.breaks } : {}),
            }
          : {}),
      })
      .catch((): AwakenReply => ({ ok: false, error: "network" }));
    if (!current()) return;
    this.processing = this.acting = false;
    this.pendingSince = 0;
    if (!result.ok || !result.outcome) {
      this.hasRequest = false;
      this.visualTurn = undefined;
      const reason = result.ok ? "protocol" : result.error;
      this.trace(
        "response",
        reason === "network" ||
          reason === "cancelled" ||
          reason === "timeout" ||
          reason === "takeover" ||
          reason === "noTarget" ||
          reason === "ambiguous" ||
          reason === "unverifiedDraft" ||
          reason === "obscured" ||
          reason === "focus" ||
          reason === "closePending" ||
          reason === "windowClosePending" ||
          reason === "uncertain" ||
          reason === "stillWaiting" ||
          reason === "protocol"
          ? reason
          : "unknown",
        this.taskStarted,
      );
      if (reason === "locked" || reason === "expired") return this.end(reason);
      // A network failure on a later decision cannot roll back earlier
      // inputs. A generic "try again" could cause duplicate changes.
      if (
        this.inputDispatched &&
        (reason === "network" || reason === "timeout")
      )
        this.state.notice = "interruptedAfterInput";
      else this.state.notice = reason === "timeout" ? "stalled" : reason;
      return this.render();
    }
    const out = result.outcome;
    if (out.kind === "handoff") return this.pause(out.reason);
    this.awaitingAnswer = out.kind === "ask";
    if (out.kind === "insertDraft") {
      this.insertDraft(out.text);
    } else if (out.kind !== "done") {
      await this.execute(
        out.kind === "draft" ? "prepare_task" : "show_text",
        { text: out.text, read_aloud: out.kind === "read" },
        current,
      );
      if (!current()) return;
    }
    this.visualTurn = undefined;
    this.finishTurn(out.kind === "insertDraft" ? "draft" : out.kind);
    this.render();
  }
  private event(e: LivePacket) {
    if (this.done) return;
    const now = Date.now();
    if (e.type === "error") {
      const error = record(e.error);
      const failed = liveFailure(error);
      // The service can reject one optional context update while audio and
      // the session remain healthy. Only downgrade a correlated rejection.
      if (
        this.visual &&
        failed === "protocol" &&
        error.type === "invalid_request_error" &&
        typeof error.client_event_id === "string" &&
        this.updates.delete(error.client_event_id)
      ) {
        this.trace("liveError", "rejected");
        return;
      }
      this.trace(
        "liveError",
        failed === "quota" ||
          failed === "busy" ||
          failed === "invalid" ||
          failed === "access" ||
          failed === "timeout" ||
          failed === "limit"
          ? failed
          : "protocol",
      );
      this.end(failed);
      return;
    }
    if (!this.state.started || this.paused) return;
    if (
      this.visual &&
      typeof e.client_event_id === "string" &&
      (e.type === "session.thinking.appended" ||
        e.type === "session.instructions.appended")
    )
      this.updates.delete(e.client_event_id);
    this.visualEvent(e, now);
  }
  private finishTurn(
    result: "answer" | "ask" | "read" | "draft" | "done" = "done",
  ) {
    this.pendingSince = 0;
    this.trace("response", result, this.taskStarted);
    if (!this.desktop) return;
    this.hasRequest = false;
    this.lastInteraction = Date.now();
  }
  private async execute(
    name: unknown,
    args: LivePacket,
    current: () => boolean,
  ) {
    if (name === "show_text") {
      if (
        typeof args.text !== "string" ||
        !args.text.trim() ||
        args.text.length > 6000
      )
        return blocked;
      if (args.read_aloud === true && this.link.read) {
        const content = args.text.trim();
        this.trace("read", "started");
        this.reading = true;
        const readEpoch = this.epoch;
        this.link.read(
          content,
          /[\u3400-\u9fff]/.test(content)
            ? "zh-CN"
            : /[a-z]/i.test(content) || this.lang
              ? "en-US"
              : "zh-CN",
          (ok) => {
            if (this.done || !this.reading || this.epoch !== readEpoch) return;
            this.reading = false;
            this.trace("read", ok ? "done" : "readUnavailable");
            if (!ok) {
              this.turn++;
              this.text =
                (this.lang
                  ? "No local voice is available.\n\n"
                  : "未找到可用的本机语音。\n\n") + content;
            }
            this.render();
          },
        );
        this.render();
        return { status: "readout_requested" };
      }
      this.trace(this.awaitingAnswer ? "question" : "answer", "done");
      this.text = args.text.trim();
      this.turn++;
      this.state.notice = undefined;
      this.render();
      return { status: "shown" };
    }
    if (name === "prepare_task") {
      const text = typeof args.text === "string" ? args.text.trim() : "";
      if (this.paused || !text || text.length > 6000) return blocked;
      if (this.draftDestination !== this.hooks.destination()) {
        this.state.notice = "chatChanged";
        return blocked;
      }
      if (!(await this.review({ type: "task", text })) || !current())
        return denied;
      return this.insertDraft(text);
    }
    return blocked;
  }
  private insertDraft(text: string) {
    if (this.draftDestination !== this.hooks.destination()) {
      this.state.notice = "chatChanged";
      return blocked;
    }
    if (!text.trim() || text.length > 6000 || !this.hooks.insert(text)) {
      this.state.notice = "draftBlocked";
      return blocked;
    }
    this.state.notice = "draft";
    return { status: "inserted", sent: false };
  }
  private review(value: Approval) {
    this.state.pending = value;
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => this.approve?.(false), 45000);
      this.approve = (allow) => {
        clearTimeout(timer);
        this.approve = undefined;
        this.state.pending = undefined;
        this.render();
        resolve(allow);
      };
      this.render();
    });
  }
  answer(allow: boolean) {
    this.lastInteraction = Date.now();
    this.approve?.(allow);
  }
  conversationChanged() {
    if (this.draftDestination === this.hooks.destination()) return;
    this.draftDestination = undefined;
    this.previewTurn = undefined;
    if (!this.state.pending) return;
    this.invalidate();
    this.state.notice = "chatChanged";
    this.render();
  }
  private clearVideo() {
    this.mediaEpoch++;
    clearTimeout(this.frameTimer);
    void this.link.video(null).catch(() => this.end("video"));
    this.state.sharing = false;
  }
  private watchFront() {
    if (this.voiceOffline) return;
    if (!this.desktop || this.paused || this.done) return;
    const epoch = ++this.mediaEpoch;
    const valid = () => !this.done && epoch === this.mediaEpoch && !this.paused;
    const sample = async () => {
      if (!valid()) return;
      try {
        const r = await this.host.command({ type: "front", id: this.id });
        if (!valid()) return;
        if (!r.ok && (r.error === "expired" || r.error === "locked"))
          return this.end(r.error);
        if (!r.ok || !r.skipped) {
          let sharing = false;
          if (r.ok && r.png && r.application) {
            sharing = await this.link.video(r.png);
            if (!valid()) return;
          }
          if (!sharing && this.state.sharing) await this.link.video(null);
          if (!valid()) return;
          if (this.state.sharing !== sharing) {
            this.state.sharing = sharing;
            this.render();
          }
        }
      } catch {
        if (valid()) {
          if (this.visual) {
            this.state.sharing = false;
            void this.link.video(null).catch(() => {});
            if (valid()) this.frameTimer = setTimeout(() => void sample(), 850);
            return;
          }
          this.clearVideo();
          this.state.notice = "video";
          this.render();
        }
        return;
      }
      if (valid())
        this.frameTimer = setTimeout(
          () => void sample(),
          this.visual && this.hasRequest ? 230 : 560,
        );
    };
    this.frameTimer = setTimeout(() => void sample(), this.visual ? 80 : 400);
  }
}
