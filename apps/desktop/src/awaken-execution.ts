import type {
  Context,
  Decision,
  DesktopFrame,
  Position,
} from "./awaken-decision.ts";
import { surfaceRoute } from "./awaken-surfaces.ts";
import type { Hit, VisualInput } from "./awaken-visual.ts";
import { privateWindow } from "../../../packages/contracts/src/awaken.ts";

// This is run-local state, never model-provided permissions or a durable history.
const normalize = (value: string) =>
  value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
export const applicationQuery = (s: string) =>
  /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} ._+()\-]{0,62}$/u.test(s) &&
  !s.includes("..") &&
  !privateWindow(s);
export type RouteProblem =
  | "searchResult"
  | "surface"
  | "field"
  | "multiline"
  | "changed"
  | "menu"
  | "unknownTarget"
  | "navigationSource"
  | "navigationSlot"
  | "launcherAmbiguous"
  | "webAddress"
  | "webUnconfirmed"
  | "draft"
  | "permission";
const instructions: Record<RouteProblem, string> = {
  searchResult:
    "Only an application result can launch. Choose a different app-name query, a verified app result, or leave search and use a visible route.",
  surface:
    "The prior location is not an actionable control. Use a different interior point, a visible menu or a supported shortcut.",
  field:
    "No text was entered. Use composeChat only for an external conversation. For an explicitly requested append to the current SelfMe conversation use insertDraft. For visible editing, inspect the actual insertion point and use focusAndType.",
  multiline:
    "No text was inserted. The focused field did not accept multiline text. Bind the actual document with focusAndType. Do not substitute a submit key, another click on the same field, or another copy of the same command.",
  changed:
    "The old coordinates expired before input. Rebind the current visible target.",
  menu: "Read the current menu, choose its exact item and intended check state. A submenu must open before a child can be chosen.",
  launcherAmbiguous:
    "Several launchers share a name. Do not choose a copy arbitrarily. Use visitSite for a requested website, an unambiguous running application for switching, or ask which copy to use.",
  webAddress:
    "No input was sent. Never type into the address bar. For a website requested in the user's own words use visitSite with website intent, a verbatim quote, and the public home URL or their exact web link. Otherwise use a different visible control or ask for the actual site. No permission or takeover is needed.",
  webUnconfirmed:
    "This site has already been dispatched. Do not open it again. Verify the actual page or wait if still loading.",
  unknownTarget:
    "No input was dispatched. Inspect the current screen and choose an available action with a valid target.",
  navigationSource:
    "No input sent. Bind the destination to a short exact quote from the user, including the original pendingQuestion.request or replies for a continuation. Use window for returnWindow and tabs for selectTab or closeTabs. Screen labels and goal summaries are not quotes. Keep extracted content in readings only.",
  navigationSlot:
    "No input sent. Re-read the current slots. returnWindow takes one recentWindows slot; selectTab and closeTabs use visibleTabs on the current window. If the destination is already in front, work there. If absent, use another visible route without opening a duplicate.",
  draft:
    "Verify the recipient and exact visible draft. No message has been sent.",
  permission: "A protected action cannot be performed as an ordinary control.",
};
export type Attempt = {
  action: Decision["kind"];
  obstacle: RouteProblem;
  tryInstead: string;
};
export class RouteHistory {
  private readonly attempts: Attempt[] = [];
  private readonly seen = new Set<string>();
  get recent() {
    return this.attempts.slice(-3);
  }
  // Bound identical failed proposals and total failed attempts. Only a
  // confirmed new input starts another epoch. This never retries an input.
  miss(step: Decision, why: RouteProblem) {
    const token = JSON.stringify([
      why,
      step.kind,
      step.slots,
      step.key,
      normalize(step.target),
      step.x,
      step.y,
      step.kind === "search" ? normalize(step.text) : "",
    ]);
    if (this.seen.has(token) || this.seen.size >= 3) return false;
    this.seen.add(token);
    this.attempts.push({
      action: step.kind,
      obstacle: why,
      tryInstead: instructions[why],
    });
    return true;
  }
  advanced() {
    this.attempts.length = 0;
    this.seen.clear();
  }
}

// Query text is ephemeral. Ownership ends on physical input, focus change,
// closing the search surface or a session boundary. Never type into a user's
// unrelated search, use blind Return, or repeat a previous query in a loop.
export class SystemSearch {
  private active?: {
    stamp: string;
    focus?: string;
    query: string;
    tried: string[];
  };
  clear() {
    this.active = undefined;
  }
  observe(f: DesktopFrame | undefined) {
    const a = this.active;
    if (!a) return;
    if (
      !f?.search ||
      f.studio ||
      f.held ||
      a.stamp !== f.stamp ||
      (a.focus && a.focus !== f.focus)
    ) {
      this.clear();
      return;
    }
    a.focus = f.focus;
    return { query: a.query, tried: [...a.tried] };
  }
  begin(query: string, stamp: string, replace: boolean) {
    this.active = {
      query,
      stamp,
      tried: [...(replace ? (this.active?.tried ?? []) : []), query],
    };
  }
  owns(f: DesktopFrame) {
    return !!this.observe(f);
  }
  bind(f: DesktopFrame, step: Decision): VisualInput | undefined {
    const text = step.text.trim();
    if (!applicationQuery(text)) return;
    if (!f.search) return { kind: "search", text };
    const current = this.observe(f);
    if (
      !current ||
      current.tried.length >= 4 ||
      current.tried.some((q) => normalize(q) === normalize(text))
    )
      return;
    return { kind: "search", text, replaceSearch: true };
  }
}

// Identity is supplied from the visible header twice, first before writing,
// then independently before sending. The existing OS fence, draft readback,
// latest screenshot and destination must all agree. No dispatch on ambiguity.
export function sameDestination(
  start: Decision["message"],
  next: Decision["message"],
) {
  return (
    !!start &&
    !!next &&
    !!normalize(start.recipient) &&
    normalize(start.recipient) === normalize(next.recipient) &&
    start.audience === next.audience
  );
}
// The model owns meaning. Only check literal provenance here. A paused
// utterance may be continued; an assistant question is never user evidence.
// Keep the original order. A phrase may straddle microphone packets or
// clarification turns. Only the model decides whether earlier words apply.
function userSources(
  c: Context,
  relation: NonNullable<Decision["intent"]>["relation"],
) {
  if (relation !== "continue" && relation !== "correct") return [c.text];
  const words = [
    ...(c.pending
      ? [c.pending.request, ...c.pending.replies]
      : (c.taskInputs ?? [])),
    ...(c.interrupted?.utterances ?? []),
    c.text,
  ];
  return words.length === 1 ? words : [words.join(""), words.join(" ")];
}
// Speech recognition can wrap each fragment of the SAME utterance in
// separate quotes. Compare only transcription typography, never choose a
// verb, recipient, translation or span here. Dispatch the model's original
// body unchanged. Do not fold numbers, operators, links or user-typed text.
function evidence(value: string, spoken: boolean) {
  const raw = value.normalize("NFC");
  if (!spoken) return raw;
  return raw
    .replace(/…+(?=[”」』])/gu, "")
    .replace(/[“”„‟"「」『』]/gu, "")
    .replace(/，/gu, ",")
    .replace(/。/gu, ".")
    .replace(/[ \t]+/gu, " ")
    .replace(/(?<=[\p{Script=Han}]) (?=[\p{Script=Han}])/gu, "")
    .replace(/ *([,]) */gu, "$1");
}
function contains(sources: string[], text: string) {
  return !!text.trim() && sources.some((s) => s.includes(text));
}
// A model-proposed field value may have the very same digits as the
// speech transcript in a different script. Prove the complete digit string
// in the source. Never derive a number, operation or text from the speech.
// Formatting each proposed digit separately preserves leading zeros.
const decimal = new Intl.NumberFormat("zh-Hans-u-nu-hanidec", {
  useGrouping: false,
});
const symbols = Array.from("0123456789", (digit) =>
  decimal.format(Number(digit)),
);
const isDigit = (c: string) =>
  c === "零" || symbols.includes(c) || (c >= "0" && c <= "9");
function fieldEvidence(
  c: Context,
  sources: string[],
  proposal: string,
  eligible: boolean,
) {
  // The planner supplies the complete formatting. For ordinary dictated
  // documents a line break need not occur literally in a speech transcript.
  // Require every proposed line, in order and without reusing a source span.
  if (
    eligible &&
    c.spoken &&
    !c.recheck &&
    !c.draftReady &&
    !c.deliveryCheck &&
    proposal.includes("\n")
  ) {
    const lines = proposal.split("\n").filter((line) => line.trim());
    return (
      lines.length > 0 &&
      sources.some((source) => {
        let at = 0;
        for (const line of lines) {
          const next = source.indexOf(line, at);
          if (next < 0) return false;
          at = next + line.length;
        }
        return true;
      })
    );
  }
  if (
    !eligible ||
    !c.spoken ||
    c.recheck ||
    c.draftReady ||
    c.deliveryCheck ||
    !/^[0-9]+$/u.test(proposal)
  )
    return contains(sources, proposal);
  const spelling = Array.from(proposal, (d) => symbols[Number(d)]).join("");
  return sources.some((source) => {
    const raw = source.replaceAll("零", symbols[0]);
    for (const candidate of [proposal, spelling]) {
      let index = raw.indexOf(candidate);
      while (index !== -1) {
        if (
          !isDigit(raw.charAt(index - 1)) &&
          !isDigit(raw.charAt(index + candidate.length))
        )
          return true;
        index = raw.indexOf(candidate, index + 1);
      }
    }
    return false;
  });
}
export function suppliedValue(c: Context, text: string, field = false) {
  return fieldEvidence(
    c,
    userSources(c, c.intent?.relation ?? "new").map((s) => s.normalize("NFC")),
    text.normalize("NFC"),
    field && c.intent?.effect === "ordinary",
  );
}
// Keep the latest value per label. A clarification may continue this
// task, but unrelated utterances must not inherit its extracted data.
export function mergedReadings(c: Context, d: Decision) {
  const followup =
    d.intent?.relation === "continue" || d.intent?.relation === "correct";
  const earlier = followup && !c.readings ? c.clarificationReadings : undefined;
  const values = new Map<string, NonNullable<Decision["readings"]>[number]>();
  for (const item of [
    ...(c.readings ?? earlier ?? []),
    ...(d.readings ?? []),
  ]) {
    if (
      !item.label.trim() ||
      !item.value.trim() ||
      /[\x00-\x1f\x7f\u2028\u2029]/.test(item.label + item.value)
    )
      continue;
    values.delete(item.label);
    values.set(item.label, item);
  }
  return [...values.values()].slice(-6);
}

// Only compare the proposed output with the values the model identified.
// Formatting cannot introduce new words, shortcuts or a line break.
function matchesReadings(text: string, values: string[]) {
  if (values.includes(text)) return true;
  const tokens = new Set(values.filter(Boolean));
  const seen = new Set<number>([0]);
  for (const pos of seen) {
    let start = pos;
    while (
      start < text.length &&
      start - pos < 4 &&
      /[\p{P}\p{Zs}]/u.test(text[start])
    )
      start++;
    for (let i = pos; i <= start; i++) {
      for (const value of tokens) {
        if (!text.startsWith(value, i)) continue;
        const end = i + value.length;
        if (
          end === text.length ||
          (text.length - end <= 4 && /^[\p{P}\p{Zs}]+$/u.test(text.slice(end)))
        )
          return true;
        seen.add(end);
      }
    }
  }
  return false;
}

export function navigationProblem(
  c: Context,
  d: Decision,
): RouteProblem | undefined {
  const i = d.intent;
  const tabs = d.kind === "closeTabs" || d.kind === "selectTab";
  if (
    !i ||
    (!tabs && d.kind !== "returnWindow") ||
    i.effect !== (tabs ? "tabs" : "window") ||
    i.body ||
    d.text ||
    d.message ||
    !i.quote.trim() ||
    !userSources(c, i.relation).some((s) =>
      s.normalize("NFC").includes(i.quote.normalize("NFC")),
    )
  )
    return "navigationSource";
  if (!surfaceRoute(c, d)) return "navigationSlot";
}

export function grounded(c: Context, d: Decision) {
  const i = d.intent;
  if (d.kind === "draft" || d.kind === "insertDraft") {
    // No implicit transfer from the screen, a model suggestion, or an old turn.
    if (
      !i ||
      i.effect !== "studio" ||
      !i.quote.trim() ||
      c.recheck ||
      c.deliveryCheck ||
      d.message ||
      i.body
    )
      return false;
    const sources = userSources(c, i.relation);
    if (
      !sources.some((s) =>
        s.normalize("NFC").includes(i.quote.normalize("NFC")),
      )
    )
      return false;
    return (
      !!d.text.trim() ||
      (d.kind === "insertDraft" && i.relation === "continue" && !!c.preview)
    );
  }
  if ((d.kind === "key" && d.key === "ClearEditor") !== (i?.effect === "clear"))
    return false;
  if (
    i?.effect === "clear" &&
    (c.recheck ||
      !!d.text ||
      !!d.message ||
      !!c.draftReady ||
      !!c.deliveryCheck ||
      !i.quote.trim() ||
      !c.text.normalize("NFC").includes(i.quote.normalize("NFC")))
  )
    return false;
  const tabOp = d.kind === "closeTabs" || d.kind === "selectTab";
  if (
    tabOp ||
    d.kind === "returnWindow" ||
    i?.effect === "tabs" ||
    i?.effect === "window" ||
    d.slots
  ) {
    return !navigationProblem(c, d);
  }
  if (!i) return d.kind !== "visitSite"; // native continuations have already been checked
  if ((d.kind === "visitSite") !== (i.effect === "website")) return false;
  if (i.effect === "choice") {
    return (
      d.kind === "click" &&
      !c.recheck &&
      !c.deliveryCheck &&
      !c.draftReady &&
      !d.text &&
      !d.message &&
      !i.body &&
      !d.finishOnMatch &&
      d.desiredState == null &&
      !!d.target.trim() &&
      !!i.quote.trim() &&
      c.text.normalize("NFC").includes(i.quote.normalize("NFC"))
    );
  }
  if (
    i.effect === "cookies" &&
    (d.kind !== "click" ||
      c.recheck ||
      !i.quote.trim() ||
      !c.text.normalize("NFC").includes(i.quote.normalize("NFC")))
  )
    return false;
  const spoken = c.spoken === true;

  // The action itself still needs an exact quote. Speech typography is
  // relevant only for the body, not shortcuts, destinations or permission.
  const exact = userSources(c, i.relation).map((s) => s.normalize("NFC"));
  if (i.effect !== "ordinary" && !contains(exact, i.quote.normalize("NFC")))
    return false;
  const dictated =
    spoken &&
    d.key !== "KeySequence" &&
    ["composeChat", "type", "focusAndType"].includes(d.kind);
  const sources = dictated ? exact.map((s) => evidence(s, true)) : exact;
  if (i.body === "observed") {
    // An extracted value is data for an ordinary editor only. Keep it out
    // of userSources, shortcuts, chat drafts, permission and app commands.
    if (
      i.effect !== "ordinary" ||
      d.message ||
      c.recheck ||
      c.deliveryCheck ||
      c.draftReady ||
      !c.frame ||
      c.frame.search ||
      c.frame.held ||
      c.frame.studio ||
      (d.kind !== "type" && d.kind !== "focusAndType") ||
      !d.text.trim() ||
      /[\x00-\x1f\x7f\u2028\u2029]/.test(d.text)
    )
      return false;
    const followup = i.relation === "continue" || i.relation === "correct";
    const values = mergedReadings(c, d).map((r) => r.value);
    if (followup && c.lastAnswer) {
      if (c.lastAnswer.includes(d.text)) return true;
      values.push(c.lastAnswer);
    }
    return matchesReadings(d.text, values);
  }
  if (
    i.body === "literal" &&
    (["type", "composeChat", "focusAndType"].includes(d.kind) ||
      d.key === "KeySequence") &&
    !fieldEvidence(
      c,
      sources,
      evidence(
        // A leading line break is an insertion position, never permission
        // to submit. The native editor still has to attest multiline support.
        !d.message && (d.kind === "type" || d.kind === "focusAndType")
          ? d.text.replace(/^\n+/, "")
          : d.text,
        dictated,
      ),
      dictated &&
        !d.message &&
        i.effect === "ordinary" &&
        (d.kind === "type" || d.kind === "focusAndType"),
    )
  )
    return false;
  if (
    d.kind === "composeChat" &&
    (i.body === "existing" || !i.body || !d.message)
  )
    return false;
  if (i.effect === "send") {
    if (
      d.kind === "composeChat" ||
      (d.message && (d.kind === "type" || d.kind === "focusAndType"))
    ) {
      // When the body contains the very same words, require a separate
      // occurrence of the quoted direction outside the dictated span.
      if (i.body === "literal") {
        const body = evidence(d.text, dictated),
          quote = evidence(i.quote, dictated);
        const separate = sources.some((user) => {
          const at = user.indexOf(body);
          return (
            at >= 0 &&
            (user.slice(0, at).includes(quote) ||
              user.slice(at + body.length).includes(quote))
          );
        });
        if (!separate) return false;
      }
      if (!i.body || i.body === "existing") return false;
    }
    if (
      d.kind === "sendChat" &&
      (i.body !== "existing" || i.relation === "new")
    )
      return false;
  }
  if (d.kind === "sendChat" && i.effect !== "send") return false;
  return true;
}
export function requestedDelivery(c: Context) {
  return !c.recheck && c.intent?.effect === "send";
}
export function areaKey(b: DesktopFrame["windowBounds"]) {
  return b ? [b.x, b.y, b.width, b.height].join(",") : "";
}
export type EditAnchor = {
  frame: DesktopFrame;
  point: Position;
  stamp: string;
};
export function sameEditorSurface(a: EditAnchor, f: DesktopFrame) {
  return (
    !f.held &&
    !f.studio &&
    !f.search &&
    a.stamp === f.stamp &&
    f.application === a.frame.application &&
    f.focus === a.frame.focus &&
    f.windowToken === a.frame.windowToken &&
    (!f.windowRef || f.windowRef === a.frame.windowRef) &&
    areaKey(f.bounds) === areaKey(a.frame.bounds) &&
    areaKey(f.windowBounds) === areaKey(a.frame.windowBounds)
  );
}
export function canAnchorEditor(h: Hit, f: DesktopFrame) {
  return (
    (h.editable || h.visual) &&
    !h.protected &&
    !h.launcher &&
    !h.search &&
    !h.studio &&
    h.application === f.application
  );
}

export function insertionRoute(
  f: DesktopFrame,
  point: Position,
  anchor: EditAnchor | undefined,
) {
  const inside = (b: DesktopFrame["editorBounds"]) =>
    !!b &&
    point.x >= b.x &&
    point.y >= b.y &&
    point.x < b.x + b.width &&
    point.y < b.y + b.height;
  if (!inside(f.windowBounds) || f.search || f.held) return "unavailable";
  if (f.editing && inside(f.editorBounds)) return "focused";
  if (
    anchor &&
    sameEditorSurface(anchor, f) &&
    Math.hypot(point.x - anchor.point.x, point.y - anchor.point.y) < 8
  )
    return "anchored";
  return "focus";
}
export function proposalKind(name: Decision["kind"]) {
  switch (name) {
    case "draft":
    case "insertDraft":
      return "draft" as const;
    case "visitSite":
    case "selectTab":
    case "closeTabs":
    case "returnWindow":
    case "search":
    case "composeChat":
    case "focusAndType":
    case "sendChat":
    case "click":
    case "type":
    case "key":
    case "move":
    case "wait":
    case "rightClick":
    case "doubleClick":
    case "done":
    case "ask":
    case "answer":
    case "handoff":
      return name;
    default:
      return "navigate" as const;
  }
}
