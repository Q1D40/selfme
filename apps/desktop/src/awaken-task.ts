import { mergedReadings } from "./awaken-execution.ts";
import type { Context, Decision, DesktopFrame } from "./awaken-decision.ts";

// Ephemeral. A revision represents one user request, not a screenshot,
// planner response or native action. Do not write proofs or requests to logs.
export type Progress = { goals: string[]; verified: number[] };
export type InputRecord = {
  readonly revision: string;
  readonly index: number;
  readonly observation: number;
  readonly method: string;
  readonly state: "attempted" | "notSent" | "delivered" | "uncertain";
};
export class AwakenTask {
  private receipt?: InputRecord;
  private inputNumber = 0;
  private readonly revision: string;
  get lastReceipt() {
    return this.receipt;
  }
  // Record before the async boundary. A stale receipt is never a ticket for
  // a new operation. Only an explicit pre-input rejection can enable a retry.
  issue(method: string) {
    if (
      !this.current ||
      this.receipt?.state === "attempted" ||
      this.receipt?.state === "uncertain"
    )
      throw new Error("Invalid input state");
    const r: InputRecord = {
      revision: this.revision,
      index: ++this.inputNumber,
      observation: this.observation,
      method,
      state: "attempted",
    };
    this.receipt = r;
    return r;
  }
  settle(r: InputRecord, result: "notSent" | "delivered" | "uncertain") {
    if (
      this.receipt !== r ||
      r.state !== "attempted" ||
      r.revision !== this.revision
    )
      return false;
    this.receipt = { ...r, state: result };
    return true;
  }
  get uncertain() {
    return (
      this.receipt?.state === "uncertain" || this.receipt?.state === "attempted"
    );
  }

  private goals: string[];
  private verified = new Set<number>();
  private observation = 0;
  private lastInput = 0;
  private reviewed = false;
  private structured = false;
  private planned = false;
  private keptPrevious = false;
  private justKept = false;
  get retained() {
    return this.keptPrevious;
  }
  get justRetained() {
    return this.justKept;
  }
  private source: string;
  private affected = false;
  private before?: DesktopFrame;
  private current?: DesktopFrame;
  private evidence = new Set<string>();

  constructor(
    private context: Context,
    revision: string = crypto.randomUUID(),
    resume?: Progress,
  ) {
    this.revision = revision;
    this.source = context.text;
    this.goals = resume?.goals.slice() ?? [];
    if (resume) {
      this.verified = new Set(resume.verified);
      this.planned = this.structured = true;
    }
    this.publish();
  }
  private publish() {
    this.context.orderedOutcomes = this.goals.length
      ? this.goals.slice()
      : undefined;
    this.context.progressState = this.goals.length
      ? { goals: this.goals.slice(), verified: [...this.verified] }
      : undefined;
  }
  get compound() {
    return this.goals.length > 1;
  }
  get pending() {
    return this.goals.some((_, i) => !this.verified.has(i + 1));
  }
  get needsProof() {
    return this.compound || (this.structured && !!this.goals.length);
  }
  // Only an independently checked actuator result may replace the final
  // model pass, and only after the planner has proved the whole prefix.
  get lastOutstanding() {
    return (
      this.compound &&
      !this.retained &&
      !this.uncertain &&
      this.verified.size === this.goals.length - 1 &&
      !this.verified.has(this.goals.length)
    );
  }
  confirmExactResult() {
    if (!this.lastOutstanding || this.lastReceipt?.state !== "delivered")
      return false;
    this.verified.add(this.goals.length);
    this.publish();
    return true;
  }
  get dispatched() {
    return !!this.lastInput;
  }
  dispatchedFrom(frame: DesktopFrame) {
    this.before = frame;
    this.lastInput = this.observation;
    this.reviewed = false;
    this.affected = false;
  }
  observe(
    frame: DesktopFrame | undefined,
    effect?: (a: DesktopFrame, b: DesktopFrame) => boolean,
  ) {
    this.observation++;
    this.current = frame;
    if (this.before && frame && !this.affected)
      this.affected =
        this.before.focus !== frame.focus ||
        this.before.windowRef !== frame.windowRef ||
        menuKey(this.before) !== menuKey(frame) ||
        (this.before.tabs !== undefined &&
          frame.tabs !== undefined &&
          tabKey(this.before) !== tabKey(frame)) ||
        (effect?.(this.before, frame) ?? this.before.jpeg !== frame.jpeg);
  }
  // Plans and observations never confer permission to execute. The original
  // clauses remain authoritative. A later reply cannot drop an unfinished goal.
  departureChecks(step: Decision) {
    if (!this.planned || !this.compound || !step.intent?.quote) return [];
    // Keep proofs for preceding outcomes only. The final outcome (and
    // the requested destination) must still be checked after navigation.
    return (
      step.checks?.filter(({ goal }) => goal > 0 && goal < this.goals.length) ??
      []
    );
  }
  accept(step: Decision, frame: DesktopFrame | undefined) {
    this.justKept = false;
    if (
      !this.planned &&
      step.intent?.relation === "continue" &&
      this.context.pending?.progressState
    ) {
      const saved = this.context.pending.progressState;
      this.goals = saved.goals.slice();
      this.verified = new Set(saved.verified);
    }
    if (
      (step.readings?.length || this.context.clarificationReadings?.length) &&
      frame &&
      frame === this.current &&
      !frame.held &&
      !frame.search &&
      !frame.studio &&
      !this.context.recheck &&
      !this.context.deliveryCheck &&
      !this.context.draftReady &&
      !step.message &&
      step.kind !== "handoff"
    ) {
      this.context.readings = mergedReadings(this.context, step);
    }
    this.context.clarificationReadings = undefined;
    this.structured ||= step.checks !== undefined || step.goals !== undefined;
    if (!this.planned && !this.goals.length && this.structured) {
      if (step.goals?.length) this.goals = step.goals.slice();
      else if (
        this.dispatched ||
        ![
          "ask",
          "draft",
          "insertDraft",
          "answer",
          "read",
          "handoff",
          "wait",
        ].includes(step.kind)
      )
        this.goals = [this.source];
    }
    // Two separate spoken instructions can overlap while the first is still
    // being planned, in native transit, or only partly complete. Carry goals,
    // never the previous action, coordinates, credentials or dispatch rights.
    // Only the planner decides whether this is a correction, continuation,
    // cancellation or independent work.
    const prior = this.context.interrupted;
    if (
      !this.planned &&
      prior &&
      step.intent?.relation === "new" &&
      this.structured &&
      !this.context.recheck &&
      !["ask", "read", "draft", "insertDraft", "answer", "handoff"].includes(
        step.kind,
      ) &&
      prior.lastDispatch !== "attempted" &&
      prior.lastDispatch !== "uncertain"
    ) {
      const pending = prior.progress
        ? prior.progress.goals.filter(
            (_, i) => !prior.progress!.verified.includes(i + 1),
          )
        : !prior.lastDispatch && !prior.inputs.length
          ? [prior.utterances.join(" ")]
          : [];
      if (prior.unplannedTail)
        pending.unshift(prior.utterances.slice(-prior.unplannedTail).join(" "));
      const extra = pending.filter((g) => g.trim() && !this.goals.includes(g));
      if (extra.length) {
        if (!this.goals.length) this.goals = [this.source];
        this.goals.push(...extra);
        this.justKept = this.keptPrevious = true;
      }
    }
    this.planned ||= !!this.goals.length;
    if (
      !this.uncertain &&
      frame &&
      frame === this.current &&
      !frame.held &&
      (!this.dispatched || (this.observation > this.lastInput && this.affected))
    ) {
      for (const proof of step.checks ?? []) {
        const detail = proof.evidence.trim().toLowerCase();
        if (
          proof.goal <= 0 ||
          proof.goal > this.goals.length ||
          !detail ||
          this.verified.has(proof.goal) ||
          this.evidence.has(detail) ||
          /^(?:done|success|completed?|ok|verified|已完成|完成|成功|已验证)[.。!！]?$/iu.test(
            detail,
          )
        )
          continue;
        this.evidence.add(detail);
        this.verified.add(proof.goal);
      }
    }
    this.publish();
  }
  confirmDelivery(goal: number | null | undefined) {
    if (
      !goal ||
      !Number.isInteger(goal) ||
      goal < 1 ||
      goal > this.goals.length ||
      this.uncertain ||
      !this.dispatched
    )
      return;
    this.verified.add(goal);
    this.publish();
  }
  mayReview() {
    if (this.reviewed) return false;
    this.reviewed = true;
    return true;
  }
}

function tabKey(frame: DesktopFrame) {
  return JSON.stringify(frame.tabs?.map((tab) => [tab.ref, tab.selected]));
}

function menuKey(frame: DesktopFrame) {
  return JSON.stringify(
    frame.menu?.map((row) => [
      row.owner,
      row.path,
      row.label,
      row.x,
      row.y,
      row.checked,
      row.submenu,
    ]),
  );
}
