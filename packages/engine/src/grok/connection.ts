import { AcpConnection } from "../acp/connection.ts";
import { localCliEnvironment } from "../acp/environment.ts";
import { GrokRequestError } from "./errors.ts";
export class GrokConnection extends AcpConnection {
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
      { ...localCliEnvironment(environment), GROK_DISABLE_AUTOUPDATER: "1" },
      "Grok Build",
      (method, error) => new GrokRequestError(method, error),
      { form: {}, url: {} },
    );
  }
}
