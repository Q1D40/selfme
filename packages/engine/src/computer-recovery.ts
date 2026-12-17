import type { NativeItem } from "./store.ts";

export const NATIVE_COMPUTER_STALLED =
  "电脑操作未返回结果，已暂停。继续后会先核对窗口，避免重复操作。";

/** Only time out a silent follow-up to a transport failure. Ordinary long
 * gestures and requests awaiting consent have no wall-clock limit here. */
export class ComputerRecovery {
  private fault?: string;
  private pending?: { id: string; timer?: NodeJS.Timeout };
  constructor(
    readonly turnId: string,
    private readonly delay: number,
    private readonly onStall: () => void,
    private readonly waiting: () => boolean,
  ) {}

  get uncertain() {
    return !!this.pending || !!this.fault;
  }

  private clear() {
    clearTimeout(this.pending?.timer);
    this.pending = undefined;
  }

  close() {
    this.clear();
    this.fault = undefined;
  }

  progress(id: string) {
    const active = this.pending;
    if (!active || active.id !== id || !this.fault) return;
    clearTimeout(active.timer);
    active.timer = setTimeout(() => {
      if (this.pending !== active) return;
      if (this.waiting()) this.progress(id);
      else this.onStall();
    }, this.delay);
    active.timer.unref();
  }

  item(item: NativeItem, done: boolean) {
    if (
      item.type !== "mcpToolCall" ||
      (item.server !== "cua_repl" && item.server !== "computer_use")
    )
      return;
    if (!done) {
      this.clear();
      this.pending = { id: item.id };
      if (this.fault === item.server) this.progress(item.id);
      return;
    }
    if (this.pending && this.pending.id !== item.id) return;
    this.clear();
    if (item.status === "completed" && !item.error && item.success !== false)
      this.fault = undefined;
    else if (
      item.status === "failed" &&
      /MRTR rounds|input_required did not complete|request timed out|transport closed/i.test(
        JSON.stringify(item.error ?? ""),
      )
    )
      this.fault = item.server;
  }
}
