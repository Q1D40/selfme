import { AcpConnection } from "../acp/connection.ts";
import { localCliEnvironment } from "../acp/environment.ts";
import { MiniMaxRequestError } from "./errors.ts";
export class MiniMaxConnection extends AcpConnection {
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
      "MiniMax Code",
      (method, error) => new MiniMaxRequestError(method, error),
      { form: {}, url: {} },
      { plan: {} },
    );
  }
}
