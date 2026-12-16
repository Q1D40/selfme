import { acpActivity } from "../acp/activity.ts";
import { object, text, list } from "./catalog.ts";
import type { NativeItem } from "../store.ts";
import { createTwoFilesPatch } from "diff";
import path from "node:path";

/** Result-time native evidence survives later edits to the same file. */
export function dshFileChange(
  call: Record<string, unknown>,
  cwd: string,
): NativeItem | undefined {
  if (
    call.status !== "completed" ||
    !["write", "edit", "apply_patch"].includes(text(call.name))
  )
    return;
  const meta = object(call.meta),
    input = object(call.rawInput),
    operation = text(meta.operation);
  const diffs = list(meta.diffs)
    .map(object)
    .filter(
      (d) =>
        typeof d.path === "string" &&
        (d.oldText === null || typeof d.oldText === "string") &&
        typeof d.newText === "string",
    );
  if (
    operation === "create" &&
    typeof input.content === "string" &&
    typeof meta.path === "string"
  )
    return {
      id: text(call.toolCallId),
      type: "fileChange",
      status: "completed",
      source: "dsh.sdk",
      native: call,
      changes: [
        {
          path: path.resolve(cwd, meta.path),
          kind: { type: "add" },
          diff: createTwoFilesPatch(meta.path, meta.path, "", input.content),
          content: input.content,
        },
      ],
    };
  if (
    diffs.length &&
    ["edit", "replace", "update", "delete"].includes(operation)
  )
    return {
      id: text(call.toolCallId),
      type: "fileChange",
      status: "completed",
      source: "dsh.sdk",
      native: call,
      changes: diffs.map((d) => ({
        path: path.resolve(cwd, text(d.path)),
        kind: { type: operation === "delete" ? "delete" : "update" },
        diff: createTwoFilesPatch(
          text(d.path),
          text(d.path),
          text(d.oldText),
          text(d.newText),
        ),
      })),
    };
}

/** Project public SDK tool facts. Unknown types retain their original name. */
export function dshActivity(
  call: Record<string, unknown>,
  cwd: string,
): NativeItem {
  const projected = acpActivity(call, cwd, "dsh", "DeepSeek Harness").item;
  projected.source = "dsh.sdk";
  if (projected.type === "commandExecution") {
    const output = object(call.rawOutput),
      meta = object(call.meta);
    const result = object(output.result ?? meta.result);
    const streams = [
      object(result.stdout).text,
      object(result.stderr).text,
    ].filter((v) => typeof v === "string");
    if (streams.length) projected.aggregatedOutput = streams.join("\n");
    else
      projected.aggregatedOutput = list(call.content)
        .map(object)
        .map((c) => text(object(c.content).text))
        .filter(Boolean)
        .join("\n");
    if (typeof result.exitCode === "number")
      projected.exitCode = result.exitCode;
  }
  return projected;
}
