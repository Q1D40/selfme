import { randomUUID } from "node:crypto";
import {
  awakenCommand,
  type AwakenShortcutChoice,
  type AwakenSignal,
  type AwakenTrace,
  type AwakenPreferences,
  type AwakenDetail,
  type AwakenPhase,
  type AwakenReply,
} from "../../../packages/contracts/src/awaken.ts";
import { exchangeLiveOffer } from "./awaken-api.ts";

import type { AwakenVisual } from "./awaken-visual.ts";
import type {
  DevelopmentSession,
  developmentJournal,
} from "./awaken-development.ts";
export interface AwakenDependencies {
  diagnostics?: ReturnType<typeof developmentJournal>;
  shortcut?(choice: AwakenShortcutChoice): boolean;
  createVisual?(
    runId: string,
    locale: "en" | "zh-CN",
    signal: (s: AwakenSignal) => void,
    credential: () => Promise<string | null>,
    preferences?: AwakenPreferences,
    journal?: DevelopmentSession,
  ): AwakenVisual;
  reserveDisplay?(id: string): Promise<AwakenReply>;
  probeVision?(
    key: string,
    locale: "zh-CN" | "en",
    signal: AbortSignal,
  ): Promise<AwakenReply>;
  vault: {
    command(action: string, value: unknown): Promise<string | null>;
    hasEntry(): Promise<boolean>;
  };
  available(): boolean;
  trace?(record: Omit<AwakenTrace, "type" | "id">): void;
  microphone?(request: boolean): Promise<boolean>;
  desktopReady?(): boolean | Promise<boolean>;
  waitForControls?(): Promise<boolean>;
  permission(): Promise<boolean>;
  exchange?: typeof exchangeLiveOffer;
  releaseDisplay?(id: string): Promise<unknown>;
  signal(id: string, signal: AwakenSignal): void;
  present(
    phase: AwakenPhase | null,
    muted: boolean,
    level?: number,
    sharing?: boolean,
    detail?: AwakenDetail,
  ): void;
}
interface Active {
  id: string;
  runId: string;
  abort: AbortController;
  state: "permission" | "begin" | "connecting" | "connected" | "live";
  candidate?: string;
  preferences?: AwakenPreferences;
  timer: NodeJS.Timeout;
  mode?: "probe" | "desktop";
  reserved?: boolean;
  reconnecting?: boolean;
  reportedEnd?: boolean;
  visual?: AwakenVisual;
  journal?: DevelopmentSession;
  locale?: "en" | "zh-CN";
}
const cancelled = { ok: false, error: "cancelled" } as const;
export class AwakenService {
  private active?: Active;
  private releasing = false;
  private writing = false;
  constructor(private readonly deps: AwakenDependencies) {}
  get running() {
    return !!this.active;
  }
  get presenting() {
    return this.active?.state === "live" && this.active.mode === "desktop";
  }
  owns(runId: string) {
    return (
      this.presenting && this.active?.runId === runId && this.deps.available()
    );
  }
  private liveTimer(ms: number) {
    const timer = setTimeout(() => this.stop("lost"), ms);
    timer.unref();
    return timer;
  }
  signal(signal: AwakenSignal) {
    if (signal === "dismiss") this.active?.visual?.clearGuide();
    if (signal === "interrupt" || signal === "pause")
      this.active?.visual?.cancel();
    if (typeof signal === "object" && signal.type === "type")
      this.active?.visual?.supersede();
    if (this.active) this.deps.signal(this.active.id, signal);
  }
  stop(signal: AwakenSignal | null = "stop") {
    const a = this.active;
    if (!a) return;
    // A host-initiated shutdown invalidates the renderer before its final
    // event can return. Preserve the reason without logging any session data.
    if (a.state === "live" && a.mode === "desktop" && !a.reportedEnd)
      this.deps.trace?.({
        action: "connection",
        result:
          signal === "locked"
            ? "locked"
            : signal === "lost"
              ? "connection_lost"
              : "closed",
      });
    this.active = undefined;
    clearTimeout(a.timer);
    a.abort.abort();
    a.candidate = undefined;
    const stopped = a.visual?.close();
    a.journal?.end();
    const release = () =>
      a.reserved
        ? this.deps.releaseDisplay?.(a.runId).catch(() => {})
        : undefined;
    if (stopped) {
      this.releasing = true;
      void stopped.then(release, release).finally(() => {
        this.releasing = false;
      });
    } else void release();
    if (signal) this.deps.signal(a.id, signal);
    if (a.state === "live" && a.mode !== "probe")
      this.deps.present(null, false);
  }
  private async desktopReady() {
    try {
      return !!this.deps.createVisual && !!(await this.deps.desktopReady?.());
    } catch {
      return false;
    }
  }
  async command(raw: unknown): Promise<AwakenReply> {
    const parsed = awakenCommand.safeParse(raw);
    if (!parsed.success)
      return {
        ok: false,
        error:
          (raw as { type?: unknown })?.type === "connect"
            ? "invalid"
            : "protocol",
      };
    const c = parsed.data;
    if (c.type === "shortcut") {
      return this.deps.shortcut?.(c.choice)
        ? { ok: true }
        : { ok: false, error: "busy" };
    }
    if (c.type === "stop") {
      if (c.id === this.active?.id) this.stop();
      return { ok: true };
    }
    if (c.type !== "status" && !this.deps.available())
      return { ok: false, error: "locked" };
    if (c.type === "status" || c.type === "remove") {
      if (c.type === "remove" && (this.running || this.writing))
        return { ok: false, error: "busy" };
      try {
        if (c.type === "remove") {
          this.writing = true;
          try {
            await this.deps.vault.command("clear", null);
          } finally {
            this.writing = false;
          }
          return { ok: true, configured: false };
        }
        return { ok: true, configured: await this.deps.vault.hasEntry() };
      } catch {
        return { ok: false, error: "storage" };
      }
    }
    if (c.type === "microphone") {
      if (c.request && this.running) return { ok: false, error: "busy" };
      return {
        ok: true,
        microphone:
          (await this.deps.microphone?.(!!c.request).catch(() => false)) ??
          false,
      };
    }
    if (c.type === "begin") {
      if (!c.mode) return cancelled;
      if (this.releasing || this.active || this.writing)
        return { ok: false, error: "busy" };
      const a: Active = {
        id: c.id,
        runId: randomUUID(),
        abort: new AbortController(),
        state: "permission",
        timer: this.liveTimer(90000),
        mode: c.mode,
        preferences: c.preferences,
      };
      this.active = a;
      if (c.mode === "desktop") {
        const ready = await this.desktopReady();
        if (this.active !== a) return cancelled;
        if (!ready) {
          this.stop(null);
          return { ok: false, error: "window" };
        }
      }
      const ok =
        c.mode === "probe" || (await this.deps.permission().catch(() => false));
      if (this.active !== a) return cancelled;
      if (!ok) {
        this.stop(null);
        return { ok: false, error: "microphone" };
      }
      a.state = "begin";
      return { ok: true, runId: a.runId };
    }
    const a = this.active;
    if (!a || a.id !== c.id) return cancelled;
    if (c.type === "connect") {
      if (a.state !== "begin") return cancelled;
      a.state = "connecting";
      let key: string | null;
      try {
        key = c.key ?? (await this.deps.vault.command("read", null));
      } catch {
        return { ok: false, error: "storage" };
      }
      if (a !== this.active) return cancelled;
      if (!key) return { ok: false, error: "invalid" };
      if (a.mode === "probe" && this.deps.probeVision) {
        const check = await this.deps.probeVision(
          key,
          c.locale,
          a.abort.signal,
        );
        if (a !== this.active) return cancelled;
        if (!check.ok) return check;
      }
      const result = await (this.deps.exchange ?? exchangeLiveOffer)(
        key,
        c.sdp,
        c.locale,
        a.abort.signal,
      );
      if (a !== this.active) return cancelled;
      if (result.ok) {
        a.locale = c.locale;
        a.candidate = c.key;
        a.state = "connected";
      }
      return result;
    }
    if (c.type === "ready") {
      if (a.state !== "connected") return cancelled;
      a.state = "connecting";
      if (a.candidate) {
        this.writing = true;
        try {
          await this.deps.vault.command("write", a.candidate);
        } catch {
          if (this.active === a) this.stop(null);
          return { ok: false, error: "storage" };
        } finally {
          a.candidate = undefined;
          this.writing = false;
        }
      }
      if (this.active !== a) return cancelled;
      if (a.mode === "probe") {
        this.stop(null);
        return { ok: true, configured: true };
      }
      const ready = await this.desktopReady();
      if (this.active !== a) return cancelled;
      if (!ready) {
        this.stop(null);
        return { ok: false, error: "window" };
      }
      if (a.mode === "desktop" && this.deps.reserveDisplay) {
        // Reserve in the core before switching surfaces. Concurrent user stop
        // is ordered after the reservation on the same IPC channel.
        a.reserved = true;
        const r = await this.deps
          .reserveDisplay(a.runId)
          .catch((): AwakenReply => ({ ok: false, error: "closed" }));
        if (this.active !== a) return cancelled;
        if (!r.ok) {
          this.stop(null);
          return r;
        }
      }
      a.state = "live";
      clearTimeout(a.timer);
      a.timer = this.liveTimer(60 * 60 * 1000);
      this.deps.present("listening", false);
      if (a.mode === "desktop" && this.deps.waitForControls) {
        const shown = await this.deps.waitForControls().catch(() => false);
        if (this.active !== a) return cancelled;
        if (!shown) {
          this.stop(null);
          return { ok: false, error: "connection" };
        }
      }
      if (a.mode === "desktop" && this.deps.createVisual) {
        try {
          a.journal = this.deps.diagnostics?.session();
          a.visual = this.deps.createVisual(
            a.runId,
            a.locale ?? "en",
            (s) => {
              if (this.active === a) this.deps.signal(a.id, s);
            },
            () => this.deps.vault.command("read", null),
            a.preferences,
            a.journal,
          );
        } catch {
          this.stop(null);
          return { ok: false, error: "window" };
        }
      }
      return {
        ok: true,
        configured: true,
        ...(a.visual ? { visual: true } : {}),
        ...(a.mode === "desktop" ? { desktop: true } : {}),
      };
    }
    if (a.state !== "live") return cancelled;
    if (c.type === "reconnect") {
      if (
        a.mode !== "desktop" ||
        !a.visual ||
        !a.locale ||
        a.reconnecting ||
        !this.deps.available()
      )
        return cancelled;
      a.reconnecting = true;
      try {
        const key = await this.deps.vault.command("read", null);
        if (a !== this.active || !this.deps.available()) return cancelled;
        if (!key) return { ok: false, error: "invalid" };
        const response = await (this.deps.exchange ?? exchangeLiveOffer)(
          key,
          c.sdp,
          a.locale,
          a.abort.signal,
        );
        return this.active === a && this.deps.available()
          ? response
          : cancelled;
      } catch {
        return { ok: false, error: "storage" };
      } finally {
        a.reconnecting = false;
      }
    }
    if (c.type === "trace") {
      if (a.mode !== "desktop") return cancelled;
      if (c.action === "connection" && c.result !== "started")
        a.reportedEnd = true;
      this.deps.trace?.({ action: c.action, result: c.result, ms: c.ms });
      a.journal?.trace(c);
      return { ok: true };
    }
    if (c.type === "phase") {
      a.visual?.pause(c.phase === "paused");
      this.deps.present(c.phase, c.muted, c.level, c.sharing, c.detail);
      a.journal?.bubble(c.detail);
      return { ok: true };
    }
    if (c.type === "prepareVisual") {
      if (a.mode !== "desktop" || !a.visual || !this.deps.available())
        return cancelled;
      const visual = a.visual;
      const prepare = () => visual.prepareTurn(c.observe, c.speech);
      if (c.speech && a.journal) a.journal.prepare(c.speech.turn, prepare);
      else prepare();
      return { ok: true };
    }
    if (c.type === "stopVisual") {
      a.visual?.cancel();
      return { ok: true };
    }
    if (c.type === "cancelVisual") {
      a.visual?.cancel(c.turn, !!c.replacing);
      return { ok: true };
    }
    if (c.type === "visual") {
      if (!a.visual) return cancelled;
      const visual = a.visual;
      const run = () =>
        visual.run(
          c.turn,
          c.text,
          c.recheck,
          !!c.spoken,
          c.breaks,
          c.previewTurn,
        );
      const result = await (a.journal ? a.journal.run(c, run) : run());
      return this.active === a ? result : cancelled;
    }
    if (a.visual) {
      if (c.type !== "front") return cancelled;
      const result = await a.visual.stream();
      return this.active === a ? result : cancelled;
    }
    return cancelled;
  }
}
