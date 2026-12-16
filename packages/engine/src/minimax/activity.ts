import { acpActivity } from "../acp/activity.ts";
type Value = Record<string, unknown>;
const object = (v: unknown): Value =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Value) : {};
const texts = (v: unknown) =>
  Array.isArray(v)
    ? v
        .flatMap((c) => {
          const row = object(c);
          return row.type === "text" && typeof row.text === "string"
            ? [row.text]
            : [];
        })
        .join("\n")
    : "";
/** The CLI supplies MCP-style result content and native process receipts, not just ACP preview blocks. */
export function miniMaxActivity(call: Value, cwd: string) {
  const output = object(call.rawOutput),
    details = object(output.details),
    processOutput = object(details.processOutput),
    execution = object(details.execution);
  let normalized = call;
  if (call.kind === "execute" && call.rawOutput !== undefined) {
    const streams = [processOutput.stdout, processOutput.stderr].filter(
      (v) => typeof v === "string" && v.length > 0,
    );
    const content =
      texts(output.content) ||
      (streams.length
        ? streams.join("\n")
        : typeof call.rawOutput === "string"
          ? call.rawOutput
          : [output.stdout, output.stderr, output.output]
              .filter((v) => typeof v === "string")
              .join("\n"));
    if (content)
      normalized = {
        ...call,
        content: [
          { type: "content", content: { type: "text", text: content } },
        ],
      };
  }
  if (
    call.name === "task_output" &&
    (!Array.isArray(call.content) || call.content.length === 0)
  ) {
    const content = texts(output.content);
    if (content)
      normalized = {
        ...call,
        content: [
          { type: "content", content: { type: "text", text: content } },
        ],
      };
  }
  const projected = acpActivity(normalized, cwd, "minimax", "MiniMax Code");
  projected.item.native = call;
  if (projected.item.type === "commandExecution") {
    const exit = [
      processOutput.exitCode,
      execution.exitCode,
      output.exitCode,
    ].find((v) => typeof v === "number");
    if (exit !== undefined) projected.item.exitCode = exit;
  }
  return projected;
}
