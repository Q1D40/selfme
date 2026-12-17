import {
  ownedToolName,
  nativeToolInput,
} from "../../../contracts/src/tool-identity.ts";
import { isDeepStrictEqual } from "node:util";
import path from "node:path";
import { createTwoFilesPatch } from "diff";
import type { NativeItem } from "../store.ts";
type Value = Record<string, unknown>;
const object = (v: unknown): Value =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Value) : {};
const text = (v: unknown) => (typeof v === "string" ? v : "");
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const contentText = (value: unknown) =>
  list(value)
    .map(object)
    .map((i) =>
      i.type === "text"
        ? text(i.text)
        : i.type === "content"
          ? text(object(i.content).text)
          : "",
    )
    .filter(Boolean)
    .join("\n");

/** ACP exposes compaction as an ID-addressed upsert; the native summary itself stays in the CLI. */
export function acpCompaction(
  update: Value,
  owner: boolean,
  turnItems: Map<string, NativeItem>,
): NativeItem | undefined {
  const chunk = update.sessionUpdate === "compaction_summary_chunk";
  if (!owner || (!chunk && update.sessionUpdate !== "compaction_update"))
    return;
  if (
    !text(update.compactionId) ||
    (chunk && !text(object(update.content).type))
  )
    return;
  const id = "acp-compaction:" + update.compactionId;
  const previous = turnItems.get(id);
  let status: string;
  switch (chunk ? "in_progress" : update.status) {
    case "in_progress":
      status = "inProgress";
      break;
    case "completed":
      status = "completed";
      break;
    case "failed":
      status = "failed";
      break;
    case "cancelled":
      status = "interrupted";
      break;
    default:
      return;
  }
  if (
    previous &&
    (previous.status !== "inProgress" || previous.status === status)
  )
    return;
  return { id, type: "contextCompaction", status };
}

/** Keep the complete native envelope without replaying partial argument chunks as new starts. */
export function recordAcpItem(
  items: Map<string, NativeItem>,
  item: NativeItem,
  complete: boolean,
): boolean {
  const prior = items.get(item.id);
  items.set(item.id, item);
  return (
    complete ||
    item.type !== "mcpToolCall" ||
    !object(item.native).toolCallId ||
    prior?.type !== item.type ||
    prior.status !== item.status ||
    prior.tool !== item.tool ||
    prior.server !== item.server ||
    (!Object.keys(object(prior.arguments)).length &&
      !!Object.keys(object(item.arguments)).length)
  );
}
/** Convert only the ACP semantics actually supplied by the native agent. */
export function acpActivity(
  call: Value,
  cwd: string,
  agentId: string,
  name: string,
) {
  const id = text(call.toolCallId);
  const completed = call.status === "completed" || call.status === "failed";
  const status = completed ? text(call.status) : "inProgress";
  const input = object(call.rawInput);
  const diff = list(call.selfmeDiffs).map(object);
  let item: NativeItem;
  if (call.kind === "edit" && diff.length) {
    item = {
      id,
      type: "fileChange",
      status,
      source: `${agentId}.acp`,
      changes: diff
        .filter(
          (d) => typeof d.path === "string" && typeof d.newText === "string",
        )
        .map((d) => ({
          path: path.resolve(cwd, text(d.path)),
          kind: {
            type:
              d.oldText === null || object(d._meta).kind === "add"
                ? "add"
                : object(d._meta).kind === "delete"
                  ? "delete"
                  : "update",
          },
          diff: createTwoFilesPatch(
            text(d.path),
            text(d.path),
            text(d.oldText),
            text(d.newText),
          ),
          ...(d.oldText === null || object(d._meta).kind === "add"
            ? { content: d.newText }
            : {}),
        })),
      native: call,
    };
  } else if (
    call.kind === "execute" &&
    typeof input.command === "string" &&
    !ownedToolName(call.name) &&
    !/^mcp__/.test(text(call.name))
  ) {
    // ACP completion confirms the tool returned. Its subprocess can still fail.
    const output = object(call.rawOutput);
    const exit = [output.exit_code, output.exitCode, call.exitCode].find(
      (value): value is number =>
        typeof value === "number" && Number.isSafeInteger(value),
    );
    item = {
      id,
      type: "commandExecution",
      status: completed && exit !== undefined && exit !== 0 ? "failed" : status,
      ...(completed && exit !== undefined ? { exitCode: exit } : {}),
      command: input.command,
      cwd: cwd,
      aggregatedOutput: contentText(call.content),
      native: call,
    };
  } else
    item = {
      id,
      type: "mcpToolCall",
      status,
      server: name,
      tool: text(call.name) || text(call.title) || "活动记录",
      arguments: call.rawInput ?? {},
      result: { content: list(call.content) },
      summary: text(call.title),
      native: call,
    };

  return { item, completed };
}

const permissionMetadata = new WeakMap<object, Map<string, Value>>();
/** Consent metadata stays separate from execution events; it must never create a running activity. */
export function noteNativePermission(turn: object, call: Value) {
  const id = text(call.toolCallId);
  if (!id) return;
  let calls = permissionMetadata.get(turn);
  if (!calls) permissionMetadata.set(turn, (calls = new Map()));
  calls.set(id, { ...call, status: "pending" });
  if (calls.size > 128) calls.delete(calls.keys().next().value!);
}

/** Link only a unique observed/authorized native envelope with the same tool and exact structured input. */
export function nativeHostCallId(
  calls: Iterable<Value>,
  tool: string,
  input: unknown,
  turn?: object,
): string | undefined {
  const pending = turn ? permissionMetadata.get(turn) : undefined;
  const observed = [...calls, ...(pending?.values() ?? [])];
  const candidates = new Map(
    observed
      .filter((call) => {
        if (
          !["pending", "in_progress", "running", "inProgress"].includes(
            text(call.status),
          )
        )
          return false;
        const metadataName = Object.values(object(call._meta))
          .map(object)
          .map((m) => text(m.toolName))
          .find(Boolean);
        const rawName = metadataName || text(call.name) || text(call.title);
        const name = ownedToolName(rawName) || rawName;
        return (
          name === tool &&
          isDeepStrictEqual(nativeToolInput(call.rawInput, tool), input)
        );
      })
      .map((call) => [text(call.toolCallId), call]),
  );
  if (candidates.size !== 1) return undefined;
  const id = candidates.keys().next().value;
  if (id) pending?.delete(id);
  return id || undefined;
}
