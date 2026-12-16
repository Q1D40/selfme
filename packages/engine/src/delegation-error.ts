/** Machine-readable recovery for a failed proposal; no task has been staged by an unsuccessful batch. */
export class DelegationError extends Error {
  constructor(
    readonly code:
      | "invalid-proposal"
      | "stale-basis"
      | "unsupported-execution"
      | "invalid-source"
      | "missing-input"
      | "retry-limit",
    message: string,
    readonly location?: { taskKey?: string; field?: string; sourceId?: string },
    readonly retryable = true,
  ) {
    super(message);
    this.name = "DelegationError";
  }
  recovery?: Record<string, unknown> & {
    failedAttempts?: number;
    attemptLimit?: number;
  };
  result() {
    return {
      error: { code: this.code, message: this.message, ...this.location },
      applied: false,
      retryable: this.retryable,
      ...this.recovery,
    };
  }
}
