import { AcpConnection } from "../acp/connection.ts";
import { localCliEnvironment } from "../acp/environment.ts";
import { KimiRequestError } from "./errors.ts";
export class KimiConnection extends AcpConnection {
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
      "Kimi Code",
      (method, error) => new KimiRequestError(method, error),
      { form: {}, url: {} },
    );
  }
}
