import WebSocket, { type RawData } from "ws";
import type { AwakenTrace } from "../../../packages/contracts/src/awaken.ts";
import {
  type Context,
  type Decision,
  decide,
  decisionRequest,
  readDecision,
  reviewingDraft,
  VisualError,
} from "./awaken-decision.ts";
import { classifyLiveFailure } from "./awaken-api.ts";

// Only the desktop main process can construct an authenticated connection.
// Never follow a redirect with a credential and never skip the system proxy.
export function connectResponses(key: string) {
  return new WebSocket("wss://api.openai.com/v1/responses", {
    headers: { Authorization: "Bearer " + key },
    followRedirects: false,
    // Compress the image and schema without retaining a dictionary across turns.
    perMessageDeflate: {
      clientNoContextTakeover: true,
      serverNoContextTakeover: true,
      threshold: 4096,
      zlibDeflateOptions: { level: 3 },
    },
    handshakeTimeout: 2200,
    maxPayload: 2 * 1024 * 1024,
  });
}
interface Options {
  credential: () => Promise<string | null>;
  available: () => boolean;
  direct: () => Promise<boolean>;
  dial: (key: string) => WebSocket;
  http: typeof fetch;
  trace: (t: Pick<AwakenTrace, "action" | "result" | "ms">) => void;
}
type Chain = {
  id: string;
  turn: AbortSignal;
  focus: string;
  app: string;
  step: number;
};
const unavailable = () => new VisualError("network");
const aborted = () => new VisualError("cancelled");

// When a new stretch of speech overlaps an in-flight decision, the first
// transcript may retire that connection. Overlap one empty handshake with
// recognition. Room noise cannot send a frame or revoke the current turn.
export class DesktopPlanner {
  private link: PlannerLink;
  private spare?: PlannerLink;
  private expiry?: ReturnType<typeof setTimeout>;
  constructor(private readonly options: Options) {
    this.link = this.create();
  }
  private create(): PlannerLink {
    return new PlannerLink(this.options, (retired) => {
      if (this.link !== retired || !this.spare) return;
      clearTimeout(this.expiry);
      this.link = this.spare;
      this.spare = undefined;
      retired.close();
    });
  }
  private discardSpare() {
    clearTimeout(this.expiry);
    this.spare?.close();
    this.spare = undefined;
  }
  prepare(overlap = false) {
    if (!overlap || !this.link.requestPending) return this.link.prepare();
    if (this.spare) return;
    this.spare = this.create();
    this.spare.prepare();
    this.expiry = setTimeout(() => this.discardSpare(), 6000);
    this.expiry.unref();
  }
  plan(c: Context, signal: AbortSignal) {
    return this.link.plan(c, signal);
  }
  pause() {
    this.discardSpare();
    this.link.pause();
  }
  close() {
    this.discardSpare();
    this.link.close();
  }
}

// The only live request on the wire belongs to the current turn. A cancelled
// request retires its socket, including callbacks already queued for delivery.
class PlannerLink {
  private socket?: WebSocket;
  private opening?: Promise<WebSocket | undefined>;
  private busy?: WebSocket;
  private epoch = 0;
  private closed = false;
  private restUntil = 0;
  private chain?: Chain;
  private idle?: NodeJS.Timeout;
  constructor(
    private readonly options: Options,
    private readonly retired: (link: PlannerLink) => void,
  ) {}
  get requestPending() {
    return !!this.busy && !this.closed;
  }
  private release(connection?: WebSocket) {
    if (connection && connection !== this.socket) return;
    const s = this.socket;
    clearTimeout(this.idle);
    this.epoch++;
    this.socket = undefined;
    this.opening = undefined;
    this.busy = undefined;
    this.chain = undefined;
    if (s && s.readyState < 2) s.terminate();
  }
  pause() {
    this.release();
  }
  close() {
    this.closed = true;
    this.release();
  }
  private rest(s?: WebSocket) {
    if (s && this.socket !== s) return;
    this.restUntil = Date.now() + 60000;
    this.release(s);
  }
  private retireSoon(s: WebSocket) {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.release(s), 45000);
    this.idle.unref();
  }
  private async connect(epoch: number) {
    const ok = () =>
      epoch === this.epoch && !this.closed && this.options.available();
    if (!ok() || !(await this.options.direct()) || !ok()) return;
    const key = await this.options.credential();
    if (!ok() || !key) return;
    const s = (this.socket = this.options.dial(key));
    // A failed handshake may emit both error and close. Keep a listener
    // until close, including during cancellation while still connecting.
    s.on("error", () => {});
    const ready = await new Promise<boolean>((resolve) => {
      const fail = () => finish(false),
        open = () => finish(true);
      const finish = (value: boolean) => {
        s.off("open", open);
        s.off("error", fail);
        s.off("close", fail);
        resolve(value);
      };
      s.once("open", open);
      s.once("error", fail);
      s.once("close", fail);
    });
    // The opening promise owns failures until open. An early close must
    // not retire the epoch before prepare() records the failed handshake.
    if (!ready || !ok() || s.readyState !== 1) return;
    s.once("close", () => {
      if (this.socket === s && !this.busy) this.release(s);
    });
    this.retireSoon(s);
    return s;
  }
  // Speculative work is connection setup only. No request, image or
  // transcript is emitted until the coordinator asks for an actual decision.
  prepare() {
    if (
      this.closed ||
      this.opening ||
      this.socket ||
      Date.now() < this.restUntil
    )
      return;
    const epoch = this.epoch;
    const started = Date.now();
    this.opening = this.connect(epoch)
      .catch(() => undefined)
      .then((s) => {
        if (this.epoch !== epoch) return;
        this.opening = undefined;
        if (!s) this.rest();
        this.options.trace({
          action: "plannerLink",
          result: s ? "done" : "unavailable",
          ms: Date.now() - started,
        });
        return s;
      });
  }
  private async ready(signal: AbortSignal) {
    this.prepare();
    if (this.socket?.readyState === 1) return this.socket;
    if (!this.opening) return;
    // Handshake and frame capture overlap. Never block an HTTP request for
    // the duration of a network proxy / WebSocket timeout.
    const opening = this.opening;
    return new Promise<WebSocket | undefined>((resolve) => {
      const stop = () => finish();
      const finish = (s?: WebSocket) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
        resolve(s);
      };
      const timer = setTimeout(stop, 120);
      signal.addEventListener("abort", stop, { once: true });
      opening.then(finish, stop);
    });
  }
  async plan(c: Context, signal: AbortSignal): Promise<Decision> {
    const current = () =>
      !this.closed && !signal.aborted && this.options.available();
    if (!current()) throw aborted();
    const s = await this.ready(signal);
    if (!current()) throw aborted();
    if (s && s === this.socket && s.readyState === 1 && !this.busy) {
      const prev = this.chain;
      this.chain = undefined;
      const frame = c.frame;
      // Only one incremental step after observed progress in an unchanged
      // foreground. Never accumulate an unbounded chain of prior images.
      const parent =
        frame &&
        prev &&
        prev.turn === signal &&
        !reviewingDraft(c) &&
        !c.reviewChoice &&
        !c.recovery &&
        !c.recheck &&
        !frame.studio &&
        !frame.search &&
        prev.app === frame.application &&
        prev.focus === frame.focus &&
        c.steps.length > prev.step
          ? prev.id
          : undefined;
      const r = await this.step(s, c, signal, parent);
      if (!current()) throw aborted();
      if (r) return r;
    }
    this.chain = undefined;
    const key = await this.options.credential();
    if (!current()) throw aborted();
    if (!key) throw new VisualError("invalid");
    this.options.trace({ action: "planHttp", result: "started" });
    return decide(key, c, signal, this.options.http);
  }
  private step(s: WebSocket, c: Context, signal: AbortSignal, parent?: string) {
    return new Promise<Decision | undefined>((resolve, reject) => {
      clearTimeout(this.idle);
      this.busy = s;
      const trace = this.options.trace;
      const action = parent ? "planDelta" : "planSocket";
      const started = Date.now();
      trace({ action, result: "started" });
      let ended = false,
        responseId = "";
      let accepted = false,
        firstAt: number | undefined;
      const finish = (out?: Decision | VisualError, close = false) => {
        if (ended) return;
        ended = true;
        signal.removeEventListener("abort", cancel);
        s.off("message", message);
        s.off("error", lost);
        s.off("close", lost);
        clearTimeout(timer);
        if (this.busy === s) this.busy = undefined;
        if (close) {
          if (signal.aborted) {
            if (this.socket === s) {
              this.release(s);
              this.retired(this);
            }
          } else this.rest(s);
        } else if (this.socket === s) this.retireSoon(s);
        if (out instanceof VisualError) reject(out);
        else resolve(out);
      };
      const cancel = () => finish(aborted(), true);
      // If the request may have reached the model, a dropped socket must
      // not silently double bill a turn or cause a second invocation.
      const lost = () =>
        finish(signal.aborted ? aborted() : unavailable(), true);
      const message = (data: RawData) => {
        if (signal.aborted || s !== this.socket || !this.options.available())
          return cancel();
        try {
          const e = JSON.parse(data.toString());
          const id = e.response?.id ?? e.response_id;
          if (responseId && id && responseId !== id)
            return finish(new VisualError("protocol"), true);
          if (e.type === "response.created") {
            if (typeof id === "string") responseId = id;
            if (!accepted)
              trace({
                action: "planAccepted",
                result: "done",
                ms: Date.now() - started,
              });
            accepted = true;
            return;
          }
          // Timestamps only. Deltas are never executed, recorded or reused.
          if (e.type === "response.output_text.delta") {
            if (firstAt === undefined) {
              firstAt = Date.now();
              trace({
                action: "planFirst",
                result: "done",
                ms: firstAt - started,
              });
            }
            return;
          }
          if (
            e.type === "error" ||
            e.type === "response.failed" ||
            e.type === "response.incomplete"
          ) {
            const error = e.error ?? e.response?.error;
            const code = error?.code ?? e.code;
            // The service explicitly rejected this request before generating.
            // Retry once with a complete fresh prompt via the normal endpoint.
            if (
              e.type === "error" &&
              !responseId &&
              ((parent &&
                [
                  "previous_response_not_found",
                  "previous_response_id_not_found",
                ].includes(code)) ||
                [
                  "websocket_connection_limit_reached",
                  "websocket_unsupported",
                  "unsupported_transport",
                ].includes(code))
            ) {
              trace({ action, result: "rejected" });
              return finish(undefined, true);
            }
            return finish(
              new VisualError(classifyLiveFailure(e.status ?? 400, error ?? e)),
              true,
            );
          }
          if (e.type !== "response.completed") return;
          const result = readDecision(
            e.response,
            200,
            !!c.deliveryCheck,
            reviewingDraft(c),
          );
          if (
            !parent &&
            !c.reviewChoice &&
            typeof id === "string" &&
            id &&
            c.frame &&
            !c.frame.studio &&
            !c.frame.search &&
            [
              "click",
              "doubleClick",
              "scroll",
              "type",
              "focusAndType",
              "composeChat",
              "key",
            ].includes(result.kind)
          ) {
            this.chain = {
              id,
              turn: signal,
              app: c.frame.application,
              focus: c.frame.focus,
              step: c.steps.length,
            };
          }
          if (firstAt !== undefined)
            trace({
              action: "planDecode",
              result: "done",
              ms: Date.now() - firstAt,
            });
          trace({ action, result: "done", ms: Date.now() - started });
          finish(result);
        } catch (err) {
          finish(
            err instanceof VisualError ? err : new VisualError("protocol"),
            true,
          );
        }
      };
      const timer = setTimeout(
        () => finish(new VisualError("timeout"), true),
        23500,
      );
      signal.addEventListener("abort", cancel, { once: true });
      s.on("message", message);
      s.once("error", lost);
      s.once("close", lost);
      if (signal.aborted) return cancel();
      try {
        s.send(
          JSON.stringify({
            type: "response.create",
            ...decisionRequest(c, undefined, !!parent),
            ...(parent ? { previous_response_id: parent } : {}),
          }),
          (err) => {
            if (err) lost();
          },
        );
      } catch {
        finish(undefined, true);
      }
    });
  }
}
