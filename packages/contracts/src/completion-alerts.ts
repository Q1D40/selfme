import type { Snapshot } from "./contracts.ts";
import { unreadConversationResults } from "./conversation-completion.ts";

export const completionAlertWindowMs = 1000;

/** Tracks newly arrived results. The persisted receipt remains the source for the badge. */
export class CompletionAlerts {
  private sequence: number | undefined;
  private unread = new Map<string, number>();
  private eligible = new Map<string, number>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private host: {
      soundEnabled(): boolean;
      foregroundConversation(): string | null;
      playSound(): void;
      showBadge?(count: number): void;
    },
  ) {}

  get unreadCount() {
    return this.unread.size;
  }

  update(snapshot: Snapshot) {
    const previous = this.sequence;
    if (previous !== undefined && snapshot.sequence < previous) return;
    this.sequence = snapshot.sequence;
    const previousCount = this.unreadCount;
    this.unread = new Map(
      [...unreadConversationResults(snapshot)]
        .filter(([, result]) => result.outcome === "completed")
        .map(([id, result]) => [id, result.sequence]),
    );
    if (this.unreadCount !== previousCount)
      this.host.showBadge?.(this.unreadCount);
    if (previous === undefined || !this.host.soundEnabled()) return;
    const foreground = this.host.foregroundConversation();
    for (const [id, sequence] of this.unread) {
      if (id !== foreground && sequence > previous)
        this.eligible.set(id, sequence);
    }
    if (this.eligible.size && this.timer === undefined) {
      this.timer = setTimeout(() => {
        const current = this.host.foregroundConversation();
        const play =
          this.host.soundEnabled() &&
          [...this.eligible].some(
            ([id, sequence]) =>
              id !== current && this.unread.get(id) === sequence,
          );
        this.silence();
        if (play) this.host.playSound();
      }, completionAlertWindowMs);
    }
  }

  silence() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.eligible.clear();
  }

  reset() {
    this.silence();
    this.sequence = undefined;
    this.unread.clear();
    this.host.showBadge?.(0);
  }
}
