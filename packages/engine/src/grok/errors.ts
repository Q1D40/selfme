import { AcpRequestError } from "../acp/errors.ts";
export class GrokRequestError extends AcpRequestError {
  constructor(method: string, error: unknown) {
    super(method, error, "Grok Build");
    this.name = "GrokRequestError";
  }
  isMissingSession(sessionId: string) {
    return (
      ["session/load", "session/resume"].includes(this.method) &&
      [-32602, -32603].includes(this.code ?? 0) &&
      this.detail.includes(sessionId) &&
      /^(session not found|session .* not found|could not find session|no session found)/i.test(
        this.detail.trim(),
      )
    );
  }
}
