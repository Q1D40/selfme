import {
  AccessPrompt,
  VisualError,
  type Context,
  type Decision,
  type DesktopFrame,
  type Position,
} from "./awaken-decision.ts";
import type { VisualIO } from "./awaken-visual.ts";
import type { AwakenTask } from "./awaken-task.ts";

export type NativeTab = Position & {
  ref: string;
  title: string;
  selected: boolean;
  close?: Position;
};
export type SurfaceRead = { owner?: string; tabs?: NativeTab[] };
export type SurfaceOperation =
  | { kind: "returnWindow"; owner: string }
  | {
      kind: "useTab";
      owner: string;
      ref: string;
      title: string;
      point: Position;
      closing: boolean;
    };
export type RecentWindow = {
  owner: string;
  application: string;
  tabs: string[];
  editor: boolean;
  seen: number;
};
const lifetime = 180_000;

// Optional read-only enrichment must not disable normal visual planning.
// Never downgrade permission, privacy, cancellation or takeover signals.
function unavailable(error: unknown) {
  return (
    error instanceof VisualError &&
    !(error instanceof AccessPrompt) &&
    (error.beforeInput ||
      ["noTarget", "window", "unavailable"].includes(error.code))
  );
}
function visible(f: DesktopFrame) {
  return (
    f.windowRef &&
    !f.search &&
    !f.held &&
    !f.dialogRef &&
    !f.studio &&
    !f.menu?.length
  );
}

// No screenshots, field values or input authority in window history. Window
// references stay local. A slot is meaningful only within one model request.
export class SurfaceMemory {
  private windows: RecentWindow[] = [];
  private generation = 0;
  private expiry?: ReturnType<typeof setTimeout>;
  clear() {
    this.generation++;
    clearTimeout(this.expiry);
    this.expiry = undefined;
    this.windows = [];
  }
  private expire() {
    clearTimeout(this.expiry);
    const now = Date.now();
    this.windows = this.windows.filter((w) => now - w.seen < lifetime);
    const oldest = this.windows.at(-1);
    if (oldest) {
      this.expiry = setTimeout(
        () => this.expire(),
        Math.max(1, oldest.seen + lifetime - now),
      );
      this.expiry.unref?.();
    }
  }
  forget(owner: string) {
    this.windows = this.windows.filter((w) => w.owner !== owner);
  }
  async read(f: DesktopFrame, io: VisualIO) {
    if (!visible(f) || !io.inspectSurface || !io.surfaceInput) return;
    const generation = this.generation;
    let view: SurfaceRead;
    try {
      view = await io.inspectSurface(f);
    } catch (e) {
      if (unavailable(e)) return;
      throw e;
    }
    if (
      generation !== this.generation ||
      !view.owner ||
      view.owner !== f.windowRef ||
      !Array.isArray(view.tabs)
    )
      return;
    const onScreen = (p: Position) =>
      Number.isFinite(p.x) &&
      Number.isFinite(p.y) &&
      p.x >= f.bounds.x &&
      p.y >= f.bounds.y &&
      p.x < f.bounds.x + f.bounds.width &&
      p.y < f.bounds.y + f.bounds.height;
    const tabs = view.tabs.filter(
      (t) =>
        !!t.ref && !!t.title && onScreen(t) && (!t.close || onScreen(t.close)),
    );
    if (
      new Set(tabs.map((t) => t.ref)).size !== tabs.length ||
      tabs.length > 60
    )
      return;
    return tabs;
  }
  async prepare(c: Context, io: VisualIO, valid: () => boolean) {
    const f = c.frame;
    c.recentWindows = undefined;
    if (
      !f ||
      !io.inspectSurface ||
      !io.surfaceInput ||
      c.recheck ||
      c.deliveryCheck ||
      c.draftReady ||
      f.studio ||
      f.held ||
      f.search ||
      f.dialogRef ||
      f.menu?.length
    )
      return;
    const generation = this.generation;
    // Reuse only the verified list on this very capture. The native
    // adapter binds again before every action, even with the same frame.
    const tabs = f.tabs ?? (await this.read(f, io));
    if (generation !== this.generation || !valid()) return;
    const now = Date.now();
    if (tabs && f.windowRef) {
      this.forget(f.windowRef);
      this.windows.unshift({
        owner: f.windowRef,
        application: f.application,
        editor: !!f.editing,
        tabs: tabs
          .slice()
          .sort((a, b) => Number(b.selected) - Number(a.selected))
          .slice(0, 8)
          .map((t) => t.title.slice(0, 80)),
        seen: now,
      });
      this.windows.length = Math.min(this.windows.length, 6);
      // Speculative and confirmed frames may share a capture. Never mutate it.
      c.frame = { ...f, tabs };
    }
    this.expire();
    c.recentWindows = this.windows.filter((w) => w.owner !== f.windowRef);
  }
  canReturn(w: RecentWindow) {
    return (
      Date.now() - w.seen < lifetime &&
      this.windows.some((x) => x.owner === w.owner)
    );
  }
}

// Bind a model-selected visual value to its exact source spelling before
// leaving. Never take a free-form replacement from an accessibility tree.
export async function bindReadings(
  io: VisualIO,
  c: Context,
  d: Decision,
): Promise<Decision> {
  const f = c.frame;
  if (
    !io.checkReadings ||
    !f ||
    !visible(f) ||
    !d.readings?.length ||
    d.readings.length > 6 ||
    c.recheck ||
    c.deliveryCheck ||
    c.draftReady ||
    d.message ||
    d.kind === "handoff" ||
    d.readings.some((r) => !r.value || r.value.length > 300)
  )
    return d;
  const input = d.readings.map((r) => r.value);
  const fold = (s: string) => s.replace(/[‐‑‒–—−﹣－]/gu, "-");
  let values: (string | null)[];
  try {
    values = await io.checkReadings(f, input);
  } catch (e) {
    if (unavailable(e)) return d;
    throw e;
  }
  if (values?.length !== input.length) return d;
  const readings = d.readings.map((r, i) => {
    const exact = values[i];
    return exact && fold(exact) === fold(r.value)
      ? { label: r.label, value: exact }
      : r;
  });
  if (values.some((v, i) => v && v === readings[i].value))
    io.trace({ action: "valueTransfer", result: "observed" });
  return { ...d, readings };
}

type Route = { window: RecentWindow } | { tabs: NativeTab[]; closing: boolean };
export function surfaceRoute(c: Context, d: Decision): Route | undefined {
  const f = c.frame;
  if (
    !f ||
    f.search ||
    f.dialogRef ||
    f.studio ||
    f.held ||
    f.menu?.length ||
    c.recheck ||
    c.deliveryCheck ||
    c.draftReady
  )
    return;
  const slots = d.slots;
  if (
    !slots?.length ||
    slots.length > 12 ||
    slots.some((x) => !Number.isInteger(x) || x < 1) ||
    new Set(slots).size !== slots.length
  )
    return;
  if (d.kind === "returnWindow") {
    const window = c.recentWindows?.[slots[0] - 1];
    return window &&
      window.owner !== f.windowRef &&
      slots.length === 1 &&
      !d.intent?.pointerOnly
      ? { window }
      : undefined;
  }
  const closing = d.kind === "closeTabs";
  if (
    !visible(f) ||
    !f.tabs?.length ||
    (!closing && (d.kind !== "selectTab" || slots.length !== 1))
  )
    return;
  const tabs = slots.map((slot) => f.tabs![slot - 1]);
  if (tabs.some((t) => !t || (closing && !t.close))) return;
  return { tabs: tabs.sort((a, b) => b.x - a.x), closing };
}

type Execution = {
  c: Context;
  route: Route;
  io: VisualIO;
  task: AwakenTask;
  memory: SurfaceMemory;
  turn: string;
  capture: () => Promise<DesktopFrame>;
  wait: (ms: number) => Promise<void>;
  check: () => void;
};
type Result = {
  state: "miss" | "done" | "dialog" | "uncertain";
  count: number;
  after?: DesktopFrame;
  stamp?: string;
};
// Freeze identities, never indices. Each actuator re-reads the control in the
// foreground immediately before invoking it. Stop on any unaccounted change.
export async function followSurface({
  c,
  route,
  io,
  task,
  memory,
  turn,
  capture,
  wait,
  check,
}: Execution): Promise<Result> {
  let before = c.frame!,
    count = 0,
    stamp: string | undefined;
  const result = (state: Result["state"], after?: DesktopFrame): Result => ({
    state,
    count,
    after,
    stamp,
  });
  const actions: SurfaceOperation[] = [];
  if ("window" in route) {
    if (!memory.canReturn(route.window)) return result("miss");
    actions.push({ kind: "returnWindow", owner: route.window.owner });
  } else
    for (const t of route.tabs) {
      actions.push({
        kind: "useTab",
        owner: before.windowRef!,
        ref: t.ref,
        title: t.title,
        point: t,
        closing: route.closing,
      });
    }
  for (const op of actions) {
    check();
    if (!io.surfaceInput || io.composing?.()) return result("miss");
    if (op.kind === "useTab") {
      const target = before.tabs?.find(
        (t) => t.ref === op.ref && t.title === op.title,
      );
      if (!target || before.windowRef !== op.owner) return result("miss");
      if (!op.closing && target.selected) return result("miss");
      const p = op.closing ? target.close : target;
      if (!p) return result("miss");
      op.point = { x: p.x, y: p.y };
      const aimed = await io.aim(op.point, true, () => {
        try {
          check();
          return !io.composing?.();
        } catch {
          return false;
        }
      });
      check();
      if (!aimed || io.composing?.()) return result("miss");
    }
    const action = op.kind === "useTab" ? "tabAction" : "returnWindow";
    io.trace({ action, result: "started" });
    io.activity(turn, true, undefined, true);
    const ticket = task.issue(action);
    try {
      stamp = (await io.surfaceInput(before, op)).stamp;
      task.settle(ticket, "delivered");
    } catch (e) {
      const safe = e instanceof VisualError && e.beforeInput;
      task.settle(ticket, safe ? "notSent" : "uncertain");
      if (e instanceof AccessPrompt || !safe) throw e;
      if (op.kind === "returnWindow") memory.forget(op.owner);
      io.trace({ action, result: "rejected" });
      io.activity(turn, false);
      return result("miss");
    }
    task.dispatchedFrom(before);
    check();
    if (op.kind === "useTab") io.feedback?.(op.point);
    io.activity(turn, false, true);
    let found: DesktopFrame | undefined;
    for (let i = 0; i < 6; i++) {
      await wait(i ? 120 : 65);
      check();
      let after: DesktopFrame;
      try {
        after = await capture();
      } catch (error) {
        // A cross-desktop animation can yield no stable frame for a few
        // refreshes. Observe again without dispatching the action again.
        if (i < 5 && error instanceof VisualError && error.code === "obscured")
          continue;
        throw error;
      }
      check();
      if (after.stamp !== stamp || after.held || io.composing?.())
        throw new VisualError("takeover");
      if (op.kind === "returnWindow") {
        if (after.windowRef === op.owner) {
          found = after;
          break;
        }
        continue;
      }
      if (after.dialogRef && before.application === after.application)
        return result("dialog", after);
      if (after.windowRef !== op.owner) {
        if (
          op.closing &&
          before.tabs?.length === 1 &&
          (await io.windowClosed?.(op.owner))
        ) {
          memory.forget(op.owner);
          found = after;
          break;
        }
        continue;
      }
      const tabs = await memory.read(after, io);
      check();
      if (!tabs) continue;
      const old = before.tabs!;
      const expected = old.filter((t) => !op.closing || t.ref !== op.ref);
      if (
        tabs.length !== expected.length ||
        !expected.every((t) => tabs.some((a) => a.ref === t.ref))
      )
        continue;
      if (!op.closing && !tabs.some((t) => t.ref === op.ref && t.selected))
        continue;
      // Closing one tab can start a resize animation. A tab may already
      // have disappeared while the next close control is still moving.
      // Require two matching readings bound to the same foreground frame.
      const next = actions[count + 1];
      if (op.closing && next?.kind === "useTab") {
        const match = (list: NativeTab[]) =>
          list.find((t) => t.ref === next.ref && t.title === next.title)?.close;
        const point = match(tabs);
        if (!point) continue;
        await wait(65);
        check();
        const settled = await memory.read(after, io);
        check();
        if (
          !settled ||
          settled.length !== tabs.length ||
          !tabs.every((t) => settled.some((a) => a.ref === t.ref))
        )
          continue;
        const current = match(settled);
        if (!current || current.x !== point.x || current.y !== point.y)
          continue;
        found = { ...after, tabs: settled };
      } else found = { ...after, tabs };
      break;
    }
    if (!found) {
      io.trace({ action, result: "uncertain" });
      if (op.kind === "returnWindow") {
        memory.forget(op.owner);
        return result("miss");
      }
      return result("uncertain");
    }
    count++;
    c.steps.push(
      op.kind === "returnWindow"
        ? "Previously observed window brought forward. Recheck its current contents."
        : (op.closing ? "Verified closed tab: " : "Verified selected tab: ") +
            JSON.stringify(
              (
                found.tabs?.find((t) => t.ref === op.ref)?.title ?? op.title
              ).slice(0, 120),
            ),
    );
    io.trace({ action, result: "observed" });
    before = found;
    if (count < actions.length) task.observe(found, io.effect);
  }
  return result("done", before);
}
