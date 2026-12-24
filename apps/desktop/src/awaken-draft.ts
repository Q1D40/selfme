import type { Decision, DesktopFrame, Position } from "./awaken-decision.ts";
import type { VisualIO } from "./awaken-visual.ts";
import { areaKey } from "./awaken-execution.ts";

type Editor = {
  point: Position;
  sample: DesktopFrame;
  before: boolean;
};
export type Draft = {
  text: string;
  message: Decision["message"];
  visual?: Editor;
  application: string;
  window?: string;
  bounds: string;
  display: string;
  focus: string;
  stamp: string;
  expires: number;
};
type Observer = Pick<VisualIO, "editorSample" | "stable" | "editorChanged">;
function sample(io: Observer, f: DesktopFrame, p: Position) {
  // Production captures only a thin composer strip, never a full desktop.
  return io.editorSample ? io.editorSample(f, p) : f;
}

// The voice turn and the lifetime of a visible draft are independent. This
// holds evidence of one successful insertion, never a deferred send action.
export class DraftMemory {
  private value?: Draft;
  // This receipt has no content. A barge-in after dispatch can ask to send
  // the same thing again while its effect is still unknown.
  private submittedUntil = 0;
  markSubmission() {
    this.submittedUntil = Date.now() + 60_000;
  }
  get recentlySubmitted() {
    return Date.now() < this.submittedUntil;
  }
  private timer?: ReturnType<typeof setTimeout>;
  get current() {
    if (this.value && Date.now() >= this.value.expires) this.clear();
    return this.value;
  }
  clear() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.value = undefined;
  }
  restoreUndispatched(draft: Draft) {
    const ttl = draft.expires - Date.now();
    if (ttl <= 0 || this.current) return;
    this.submittedUntil = 0;
    this.value = draft;
    this.timer = setTimeout(() => this.clear(), ttl);
    this.timer.unref?.();
  }
  replaceTurn(replacing: boolean) {
    if (!replacing || !this.value?.message) this.clear();
  }
  finishTurn() {
    if (!this.current?.message) this.clear();
  }
  record(
    io: Observer,
    frame: DesktopFrame,
    stamp: string,
    text: string,
    message: Decision["message"],
    point: Position | undefined,
    before = false,
  ) {
    this.clear();
    if (message) this.submittedUntil = 0;
    const strip = point && sample(io, frame, point);
    if (point && !strip) return;
    this.value = {
      text,
      message,
      application: frame.application,
      window: frame.windowRef ?? frame.windowToken,
      focus: frame.focus,
      stamp,
      bounds: areaKey(frame.windowBounds),
      display: areaKey(frame.bounds),
      expires: Date.now() + 60_000,
      visual: point && strip ? { point, sample: strip, before } : undefined,
    };
    this.timer = setTimeout(() => this.clear(), 60_000);
    this.timer.unref?.();
  }
  observe(io: Observer, f: DesktopFrame | undefined) {
    const draft = this.current;
    if (!draft) return;
    if (
      !f ||
      f.held ||
      f.studio ||
      f.search ||
      f.application !== draft.application ||
      f.stamp !== draft.stamp ||
      f.focus !== draft.focus ||
      (f.windowRef ?? f.windowToken) !== draft.window ||
      areaKey(f.bounds) !== draft.display ||
      areaKey(f.windowBounds) !== draft.bounds ||
      (!f.editing && !draft.visual)
    ) {
      this.clear();
      return;
    }
    const anchor = draft.visual;
    if (anchor) {
      if (!f.windowBounds) {
        this.clear();
        return;
      }
      const next = sample(io, f, anchor.point);
      if (!next) {
        this.clear();
        return;
      }
      const changed = io.editorChanged?.(anchor.sample, next, anchor.point);
      // Barge-in can arrive after the native write and before the next frame.
      // In that interval the only available sample predates the insertion.
      if (anchor.before) {
        if (changed !== true) {
          this.clear();
          return;
        }
        anchor.before = false;
        anchor.sample = next;
      } else if (
        changed !== false ||
        !io.stable(anchor.sample, next, anchor.point)
      ) {
        this.clear();
        return;
      }
    }
    return draft;
  }
}
