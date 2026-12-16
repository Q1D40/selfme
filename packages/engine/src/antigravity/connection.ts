import { AcpConnection } from "../acp/connection.ts";
import { localCliEnvironment } from "../acp/environment.ts";
import { AntigravityRequestError } from "./errors.ts";
export class AntigravityConnection extends AcpConnection {
  constructor(
    executable: string,
    args: string[],
    cwd: string,
    environment: NodeJS.ProcessEnv = process.env,
  ) {
    super(
      executable,
      args,
      cwd,
      localCliEnvironment(environment),
      "Antigravity CLI",
      (method, error) => new AntigravityRequestError(method, error),
    );
  }
}
