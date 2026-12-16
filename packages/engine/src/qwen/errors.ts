import { AcpRequestError } from "../acp/errors.ts";
export class QwenRequestError extends AcpRequestError {
  private readonly nativeCode: unknown;
  private readonly nativeSession: unknown;
  constructor(method: string, error: unknown) {
    super(method, error, "Qwen Code");
    this.name = "QwenRequestError";
    const data = (
      error && typeof error === "object" && "data" in error ? error.data : null
    ) as Record<string, unknown> | null;
    this.nativeCode = data?.code;
    this.nativeSession = data?.sessionId;
  }
  isMissingSession(sessionId: string) {
    if (!["session/load", "session/resume"].includes(this.method)) return false;
    if (
      [-32602, -32002].includes(this.code ?? 0) &&
      this.nativeSession === sessionId &&
      ["INVALID_SESSION_IDENTIFIER", "NO_SESSIONS_FOUND"].includes(
        String(this.nativeCode),
      )
    )
      return true;
    return (
      [-32602, -32603].includes(this.code ?? 0) &&
      this.detail.includes(sessionId) &&
      /session (?:not found|.*not found)|no .*session|could not find .*session/i.test(
        this.detail,
      )
    );
  }
}
