import { AcpRequestError } from "../acp/errors.ts";
export class MiniMaxRequestError extends AcpRequestError {
  private readonly resource: unknown;
  constructor(method: string, error: unknown) {
    super(method, error, "MiniMax Code");
    this.name = "MiniMaxRequestError";
    const data =
      error && typeof error === "object" && "data" in error ? error.data : null;
    this.resource =
      data && typeof data === "object" && "uri" in data ? data.uri : null;
  }
  isMissingSession(id: string) {
    return (
      ["session/resume", "session/load"].includes(this.method) &&
      this.code === -32002 &&
      this.resource === id &&
      this.message === `Resource not found: ${id}`
    );
  }
}
