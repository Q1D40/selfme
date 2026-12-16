import { readFileSync, appendFileSync } from "node:fs";

/** Opt-in settings metadata around the ordinary local workflow fixture. No real model requests. */
export function settingsProtocol() {
  const file = process.env.SELFME_SETTINGS_FIXTURE;
  if (!file) return null;
  const options = () => JSON.parse(readFileSync(file, "utf8"));
  return {
    record(message) {
      if (message.method)
        appendFileSync(file + ".jsonl", JSON.stringify(message) + "\n");
    },
    handle(message, reply, reject) {
      if (message.method === "model/list") {
        const o = options();
        setTimeout(
          () => reply(o.failList ? {} : { data: o.models, nextCursor: null }),
          o.delay ?? 0,
        );
        return true;
      }
      if (message.method === "config/read") {
        const o = options();
        const respond = () =>
          o.configError
            ? reject(o.configError)
            : reply({
                config: {
                  approval_policy: "on-request",
                  sandbox_mode: "workspace-write",
                  ...o.config,
                },
              });
        if (o.configDelay) setTimeout(respond, o.configDelay);
        else respond();
        return true;
      }
      return false;
    },
    result(message, result) {
      if (!["thread/start", "thread/resume"].includes(message.method))
        return result;
      const c = options().config,
        p = message.params;
      return {
        ...result,
        model: p.model ?? c.model,
        modelProvider: p.modelProvider ?? c.model_provider ?? "openai",
        reasoningEffort:
          p.config?.model_reasoning_effort ?? c.model_reasoning_effort ?? "low",
        serviceTier: p.serviceTier ?? c.service_tier ?? null,
      };
    },
  };
}
