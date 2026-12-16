import { AcpRequestError } from "../acp/errors.ts";
export class KimiRequestError extends AcpRequestError {
  private readonly nativeSession: unknown;
  constructor(method: string, error: unknown) {
    super(method, error, "Kimi Code");
    this.name = "KimiRequestError";
    const data = (
      error && typeof error === "object" && "data" in error ? error.data : null
    ) as Record<string, unknown> | null;
    this.nativeSession = data?.sessionId;
  }
  isMissingSession(id: string) {
    return (
      ["session/resume", "session/load"].includes(this.method) &&
      this.code === -32602 &&
      this.nativeSession === id &&
      this.message === `Unknown sessionId: ${id}`
    );
  }
}
