// Choices are ephemeral decisions on the current foreground surface. The model
// interprets what the person said. The driver checks only provenance, native
// identity, stability and scope. No application names or user-language rules.
import type { Context, Decision, DesktopFrame } from "./awaken-decision.ts";
import { inImage } from "./awaken-routes.ts";
import { grounded } from "./awaken-execution.ts";
import { cookieControl, isSendControl } from "./awaken-intent.ts";
import { privateWindow } from "../../../packages/contracts/src/awaken.ts";
import type { Hit, VisualIO } from "./awaken-visual.ts";

export function choiceIdentity(f: DesktopFrame) {
  return JSON.stringify([
    f.application,
    f.dialogRef || "",
    f.windowRef || f.windowToken || "",
    f.focus,
  ]);
}
export function choiceSurface(f: DesktopFrame | undefined) {
  return (
    f && {
      identity: choiceIdentity(f),
      stamp: f.stamp,
      expires: Date.now() + 90000,
    }
  );
}
// Only an answer to a pending question binds to the old surface. A new task
// must be decided on a new observation, without borrowing earlier consent.
export function sameQuestion(c: Context, f: DesktopFrame) {
  const old = c.pending?.surface;
  return (
    !old ||
    (old.expires > Date.now() &&
      old.identity === choiceIdentity(f) &&
      old.stamp === f.stamp)
  );
}
const title = (s: string) =>
  s
    .normalize("NFKC")
    .replace(/[’‘]/gu, "'")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();
// A unique label can refine noisy model coordinates inside a native modal.
// Never infer the user's selection from layout, button order or a default.
export function bindChoice(d: Decision, f: DesktopFrame): Decision {
  if (!f.dialogRef || d.kind !== "click" || !d.target.trim()) return d;
  const found = f.dialogButtons?.filter(
    (b) => title(b.label) === title(d.target),
  );
  if (found?.length !== 1) return d;
  const { x, y } = found[0];
  if (!Number.isFinite(x) || !Number.isFinite(y)) return d;
  return { ...d, ...inImage(f, { x, y }) };
}
export function matchesButton(d: Decision, h: Hit, f: DesktopFrame) {
  // If the OS supplied a set of enabled options, the requested label must
  // identify exactly one. Never break a tie with the model's coordinates.
  if (
    f.dialogRef &&
    f.dialogButtons?.length &&
    f.dialogButtons.filter((b) => title(b.label) === title(d.target)).length !==
      1
  )
    return false;
  return (
    d.kind === "click" &&
    !d.message &&
    d.desiredState == null &&
    !f.held &&
    !f.search &&
    !f.studio &&
    !privateWindow(f.application) &&
    !h.protected &&
    !h.visual &&
    !h.studio &&
    !h.search &&
    !h.launcher &&
    !h.editable &&
    !!h.fence &&
    !!h.label.trim() &&
    h.application === f.application &&
    (h.role === "AXButton" || h.role === "ControlType.Button") &&
    !isSendControl(h.label) &&
    !cookieControl(h.label) &&
    title(h.label) === title(d.target)
  );
}
export function independentChoice(c: Context, f: DesktopFrame): Context {
  return {
    platform: c.platform,
    locale: c.locale,
    text: c.text,
    spoken: c.spoken,
    pending: sameQuestion(c, f) ? c.pending : undefined,
    frame: f,
    reviewChoice: true,
    steps: [],
    recent: [],
    recheck: false,
  };
}
// Only overlap the two independent reads for an answer to a still-open
// native prompt. Never prefetch on ambient audio, an unrelated question,
// a draft, a stale window or a changed prompt. This request has no actuator.
export function beginChoiceReview(
  io: VisualIO,
  c: Context,
  f: DesktopFrame | undefined,
  signal: AbortSignal,
) {
  if (
    !io.reviewChoice ||
    signal.aborted ||
    !f?.dialogRef ||
    !f.dialogButtons?.length ||
    f.search ||
    f.studio ||
    f.held ||
    privateWindow(f.application) ||
    c.recheck ||
    c.deliveryCheck ||
    c.draftReady ||
    c.interrupted ||
    !c.pending?.surface ||
    c.pending.subject !== "choice" ||
    !sameQuestion(c, f)
  )
    return;
  const stop = new AbortController();
  const pending = c.pending;
  const result = io
    .reviewChoice(
      independentChoice(c, f),
      AbortSignal.any([signal, stop.signal]),
    )
    .then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
  return {
    pending,
    cancel: () => stop.abort(),
    async read() {
      const r = await result;
      if ("error" in r) throw r.error;
      return r.value;
    },
  };
}

export function verifiedChoice(
  c: Context,
  d: Decision,
  h: Hit,
  f: DesktopFrame,
  review: Decision,
) {
  // The verifier can veto the proposed option, never redirect it.
  return (
    !c.recheck &&
    !c.draftReady &&
    !c.deliveryCheck &&
    sameQuestion(c, f) &&
    matchesButton(d, h, f) &&
    review.intent?.effect === "choice" &&
    review.intent.relation !== "stop" &&
    grounded(c, review) &&
    matchesButton(review, h, f)
  );
}
