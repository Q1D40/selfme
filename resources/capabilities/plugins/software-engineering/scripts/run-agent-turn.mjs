// Optional runtime for a generated Node.js agent. The application owns the provider,
// authentication, durable state, tool schemas, and the user's actual consent.
import { isDeepStrictEqual } from "node:util";

export async function runAgentTurn({
  input,
  history = [],
  infer,
  tools = {},
  authorize,
  maxSteps = 8,
  signal,
}) {
  if (
    typeof input !== "string" ||
    typeof infer !== "function" ||
    !Number.isSafeInteger(maxSteps) ||
    maxSteps < 1 ||
    maxSteps > 64
  )
    throw new TypeError("Invalid agent turn configuration");
  const messages = [
    ...structuredClone(history),
    { role: "user", content: input },
  ];
  const uncertainWrites = new Set();
  const completedWrites = [];
  const finish = (status, extra = {}) => ({ status, messages, ...extra });
  const observe = (name, result) =>
    messages.push({ role: "tool", name, content: result });
  for (let step = 0; step < maxSteps; step++) {
    if (signal?.aborted) return finish("cancelled");
    let decision;
    try {
      decision = await infer(structuredClone(messages), { signal });
    } catch {
      return finish(signal?.aborted ? "cancelled" : "provider_unavailable");
    }
    if (signal?.aborted) return finish("cancelled");
    if (
      decision?.type === "final" &&
      typeof decision.reply === "string" &&
      decision.reply.trim()
    ) {
      messages.push({ role: "assistant", content: decision.reply });
      return finish("answered", { reply: decision.reply });
    }
    if (
      decision?.type !== "tool" ||
      typeof decision.name !== "string" ||
      !Object.hasOwn(tools, decision.name)
    ) {
      messages.push({
        role: "runtime",
        content: "Expected a final reply or one declared tool call.",
      });
      continue;
    }
    const { name, args } = decision;
    const tool = tools[name];
    if (
      !["read", "write"].includes(tool.effect) ||
      typeof tool.validate !== "function" ||
      typeof tool.execute !== "function"
    )
      throw new TypeError("Invalid declaration for tool " + name);
    let valid = false;
    if (args && typeof args === "object" && !Array.isArray(args)) {
      try {
        valid = tool.validate(args) === true;
      } catch {
        // A throwing schema validator is also an invalid tool request.
      }
    }
    if (!valid) {
      observe(name, { status: "invalid_arguments" });
      continue;
    }
    messages.push({
      role: "assistant",
      tool: name,
      args: structuredClone(args),
    });
    const operation = { name, args: structuredClone(args) };
    if (tool.effect === "write") {
      const completed = completedWrites.find(
        (entry) => entry.name === name && isDeepStrictEqual(entry.args, args),
      );
      if (completed) {
        observe(name, {
          status: "ok",
          result: structuredClone(completed.result),
          reused: true,
        });
        continue;
      }
    }
    if (tool.effect === "write" && uncertainWrites.has(name)) {
      observe(name, {
        status: "outcome_unknown",
        instruction: "Check the durable receipt before any retry.",
      });
      continue;
    }
    if (
      tool.effect === "write" &&
      (!authorize || (await authorize(operation, { signal })) !== true)
    )
      return finish("needs_confirmation", { operation });
    if (signal?.aborted) return finish("cancelled");
    try {
      const result = await tool.execute(operation.args, { signal });
      if (tool.effect === "write") {
        completedWrites.push({
          name,
          args: structuredClone(args),
          result: structuredClone(result),
        });
      }
      observe(name, { status: "ok", result });
    } catch {
      if (tool.effect === "write") uncertainWrites.add(name);
      observe(name, {
        status:
          tool.effect === "write" ? "outcome_unknown" : "tool_unavailable",
      });
    }
  }
  return finish(signal?.aborted ? "cancelled" : "step_limit");
}
