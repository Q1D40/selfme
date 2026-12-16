import { AcpConnection } from "../acp/connection.ts";
import { localCliEnvironment } from "../acp/environment.ts";
import { QwenRequestError } from "./errors.ts";
export class QwenConnection extends AcpConnection {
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
      "Qwen Code",
      (method, error) => new QwenRequestError(method, error),
      { form: {}, url: {} },
    );
  }
}
