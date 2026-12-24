// Optional development entry. Only the development builder ships it.
// Copy fields explicitly: frames, raw IPC commands, model/tool payloads,
// clipboard contents and native exception messages must never be serialized.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readdir, unlink } from "node:fs/promises";
import path from "node:path";
import type {
  AwakenCommand,
  AwakenDetail,
  AwakenReply,
  AwakenTrace,
} from "../../../packages/contracts/src/awaken.ts";
import type { Context, Decision } from "./awaken-decision.ts";

type Trace = Pick<AwakenTrace, "action" | "result" | "ms">;
type Submission = Extract<AwakenCommand, { type: "visual" }>;
type Scope = { turn: number; preview: boolean };
type Entry = Record<string, unknown>;
const hour = 3_600_000;
const segment = 512 * 1024;
const owned = /^(\d{13})-[a-f0-9-]{36}\.jsonl$/;
const nativeCodes = new Set([
  "aim_moved",
  "changed",
  "draft",
  "focus_changed",
  "intervened",
  "not_actionable",
  "permission",
  "private",
  "protected",
  "screen",
  "search",
  "system_prompt",
  "target",
  "cancelled",
  "timeout",
  "disconnected",
  "surface_changed",
  "surface_expired",
  "surface_ineligible",
  "surface_missing",
  "surface_obscured",
  "surface_unverified",
]);

// Redaction is confined to the diagnostic copy. Never rewrite a command
// or use logging to interpret what the speaker wants to do.
function redact(value: string) {
  return value
    .replace(
      /\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[\w.-]{6,}/gi,
      "[redacted]",
    )
    .replace(/\b(?:https?|file):\/\/\S+/gi, "[url]")
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "[email]")
    .replace(
      /(?:\b(?:authorization|bearer|password|passcode|secret|token|api[ _-]?key|otp)\b|密码|口令|密钥|验证码|授权码|私钥).*/gis,
      "[redacted]",
    )
    .replace(/[A-Za-z0-9_=-]{36,}/g, "[redacted]")
    .replace(/(?:\d[ -]?){6,}/g, "[number]");
}

// Use a new, private segment at startup. Time and size are independent
// limits, even if the process runs continuously or no more sessions start.
export function developmentJournal(dir: string) {
  const folder = path.join(dir, "diagnostics", "awaken-dev");
  let file = "",
    opened = 0,
    bytes = 0,
    queued = 0;
  let queue = Promise.resolve();
  const cleanup = async (now: number) => {
    const files = (await readdir(folder, { withFileTypes: true }))
      .filter((e) => e.isFile() && owned.test(e.name))
      .map((e) => e.name)
      .sort()
      .reverse();
    for (const [i, name] of files.entries()) {
      if (
        name !== file &&
        (i >= 16 || now - Number(name.slice(0, 13)) >= 24 * hour)
      )
        await unlink(path.join(folder, name)).catch(() => {});
    }
  };
  const enqueue = (job: () => Promise<void>) => {
    queue = queue.then(job).catch(() => {}); // A failed write must not block input.
  };
  const sweep = () =>
    enqueue(async () => {
      const now = Date.now();
      if (now - opened >= hour) file = "";
      await cleanup(now);
    });
  sweep();
  const timer = setInterval(sweep, hour);
  timer.unref();
  const write = (row: Entry) => {
    const time = Date.now();
    const line =
      JSON.stringify({ time: new Date(time).toISOString(), ...row }) + "\n";
    const size = Buffer.byteLength(line);
    if (queued + size > segment) return;
    queued += size;
    enqueue(async () => {
      try {
        const rotate = !file || bytes + size > segment || time - opened >= hour;
        if (rotate) {
          await mkdir(folder, { recursive: true, mode: 0o700 });
          file = time + "-" + randomUUID() + ".jsonl";
          bytes = 0;
          opened = time;
        }
        await appendFile(path.join(folder, file), line, {
          mode: 0o600,
          flag: rotate ? "wx" : "a",
        });
        bytes += size;
        if (rotate) await cleanup(time);
      } catch {
        file = "";
      } finally {
        queued -= size;
      }
    });
  };
  return {
    session: () => new DevelopmentSession(write),
    flush: () => queue,
    close() {
      clearInterval(timer);
      return queue;
    },
  };
}

export class DevelopmentSession {
  private readonly id = randomUUID();
  private readonly scope = new AsyncLocalStorage<Scope>();
  private readonly ids = new Map<string, number>();
  private current?: Scope;
  private lastBubble?: string;
  private nextPlan = 0;
  private ended = false;
  constructor(private readonly write: (entry: Entry) => void) {
    this.event("start", { platform: process.platform });
  }
  private alias(value?: string) {
    if (!value) return;
    if (!this.ids.has(value)) this.ids.set(value, this.ids.size + 1);
    return this.ids.get(value)!;
  }
  private event(event: string, extra: Entry = {}) {
    if (this.ended) return;
    const s = this.scope.getStore() ?? this.current;
    this.write({
      session: this.id,
      turn: s?.turn,
      preview: s?.preview || undefined,
      event,
      ...extra,
    });
  }
  prepare(turn: string, start: () => void) {
    this.scope.run({ turn: this.alias(turn)!, preview: true }, start);
  }
  run(c: Submission, start: () => Promise<AwakenReply>) {
    const time = performance.now();
    this.current = { turn: this.alias(c.turn)!, preview: false };
    this.lastBubble = undefined;
    return this.scope.run(this.current, async () => {
      this.event("command", {
        source: c.recheck ? "resume" : c.spoken ? "voice" : "text",
        text: redact(c.text),
        breaks: c.breaks,
      });
      const r = await start().catch((error: unknown) => {
        this.event("outcome", {
          result: "failed",
          ms: Math.round(performance.now() - time),
        });
        throw error;
      });
      this.event("outcome", {
        result: r.ok ? r.outcome?.kind : r.error,
        reason:
          r.ok && r.outcome?.kind === "handoff" ? r.outcome.reason : undefined,
        ms: Math.round(performance.now() - time),
      });
      return r;
    });
  }
  trace(t: Trace) {
    this.event("trace", { action: t.action, result: t.result, ms: t.ms });
  }
  bubble(detail?: AwakenDetail) {
    const message =
      !detail || detail.action === "draft" || detail.action === "stay"
        ? undefined
        : detail.text;
    if (!message || this.lastBubble === message) return;
    this.lastBubble = message;
    this.event("bubble", {
      text: redact(message),
      asking: detail?.awaitingAnswer,
    });
  }
  failure(operation: string, code: string) {
    this.event("native", {
      operation,
      code: nativeCodes.has(code) ? code : "native_error",
    });
  }
  async plan(c: Context, begin: () => Promise<Decision>) {
    const f = c.frame,
      seq = ++this.nextPlan;
    const started = performance.now();
    this.event("plan", {
      seq,
      request: this.scope.getStore()?.preview ? undefined : redact(c.text),
      question: !!c.pending,
      interrupted: c.interrupted?.utterances.length,
      steps: c.steps.length,
      review: !!c.reviewChoice,
      app: f?.application && redact(f.application),
      window: this.alias(f?.windowRef),
      editing: f?.editing,
      modal: !!f?.dialogRef,
      search: f?.search,
      tabs: f?.tabs?.map((t, i, list) => {
        const first = list.findIndex((other) => other.title === t.title);
        return {
          id: this.alias(t.ref),
          selected: t.selected,
          closable: !!t.close,
          sameTitleAs: first < i ? first + 1 : undefined,
        };
      }),
      previous: c.recentWindows?.map((w) => ({
        app: redact(w.application),
        window: this.alias(w.owner),
        tabs: w.tabs.length,
      })),
    });
    const d = await begin().catch((error: unknown) => {
      this.event("proposal", {
        seq,
        ms: Math.round(performance.now() - started),
        result: "failed",
      });
      throw error;
    });
    this.event("proposal", {
      seq,
      ms: Math.round(performance.now() - started),
      action: d.kind,
      slots: d.slots,
      key: d.key ?? undefined,
      relation: d.intent?.relation,
      effect: d.intent?.effect,
      goals: d.goals?.length,
      verified: d.checks?.map((x) => x.goal),
    });
    return d;
  }
  end() {
    this.event("end");
    this.ended = true;
    this.scope.disable();
    this.ids.clear();
    this.lastBubble = undefined;
  }
}
