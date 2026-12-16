import { AcpRequestError } from "../acp/errors.ts";
export class AntigravityRequestError extends AcpRequestError {
  constructor(method: string, error: unknown) {
    super(method, error, "Antigravity CLI");
    this.name = "AntigravityRequestError";
  }
  get authenticationRequired() {
    return this.code === -32000;
  }
  suggestsLoad(sessionId: string) {
    return (
      this.method === "session/resume" &&
      this.code === -32603 &&
      this.message ===
        `Failed to read session ${sessionId}; retry, or load it with session/load`
    );
  }
  isMissingSession(sessionId: string) {
    return (
      ["session/load", "session/resume"].includes(this.method) &&
      [this.detail, this.message].some((value) => {
        const lower = value.trim().toLowerCase();
        const id = sessionId.toLowerCase();
        return (
          lower.startsWith(`invalid session identifier "${id}"`) ||
          lower.startsWith(`session not found: ${id}`) ||
          lower === "session not found" ||
          (lower.includes(id) &&
            /(?:conversation|session).{0,150}(?:not found|does not exist)/i.test(
              lower,
            ))
        );
      })
    );
  }
}
