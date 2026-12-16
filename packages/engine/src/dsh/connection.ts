import { AcpConnection } from "../acp/connection.ts";
import { localCliEnvironment } from "../acp/environment.ts";
import { AcpRequestError } from "../acp/errors.ts";

export class DshRequestError extends AcpRequestError {
  constructor(method: string, value: unknown) {
    super(method, value, "DeepSeek Harness");
    this.name = "DshRequestError";
  }
  isMissingSession(id: string) {
    return (
      this.method === "session/resume" &&
      /not found|does not exist|missing session|cannot find|unreadable|incompatible/i.test(
        this.message,
      ) &&
      (this.message.includes(id) || /session/i.test(this.message))
    );
  }
}

/** Both official transports use JSON-RPC lines; the SDK has its own handshake. */
export class DshConnection extends AcpConnection {
  constructor(
    executable: string,
    args: string[],
    cwd: string,
    initialization?: Record<string, unknown>,
  ) {
    super(
      executable,
      args,
      cwd,
      localCliEnvironment(),
      "DeepSeek Harness",
      (method, error) => new DshRequestError(method, error),
      {},
      {},
      initialization ? { params: initialization } : undefined,
    );
  }
}
