import { test } from "node:test";
import assert from "node:assert/strict";
import {
  deliveryChanges,
  deliveryWorkAnchor,
  deliveryWorkPlacement,
  type DeliveryArtifact,
} from "../apps/studio/src/delivery-bindings.ts";
import { activityFileIndex } from "../apps/studio/src/conversation-activity-model.ts";
import type { RunView, WorkItem } from "../packages/contracts/src/contracts.ts";

const item = (
  id: string,
  turnId: string,
  type = "agentMessage",
  extra: Partial<WorkItem> = {},
): WorkItem => ({
  id,
  turnId,
  runId: "r",
  type,
  text: "reply",
  status: "completed",
  command: null,
  cwd: null,
  exitCode: null,
  details: "",
  createdAt: "2026-11-03T10:00:00.000Z",
  totalLength: 5,
  truncated: false,
  ...extra,
});
const artifact: DeliveryArtifact = {
  id: "a",
  runId: "r",
  sourceItemId: "tool",
  sourceTurnId: "first-turn",
  kind: "preview",
  title: "App",
  path: "/index.html",
  url: null,
  createdAt: "2026-11-03T10:00:00.000Z",
};
const owner = (
  items: readonly WorkItem[],
  status: RunView["status"] = "completed",
) => ({ id: "r", status, itemCount: items.length });

test("completed work follows its final public reply across native turns without changing source receipts", () => {
  const items = [
    item("progress", "first-turn"),
    item("tool", "first-turn", "dynamicToolCall"),
    item("check", "second-turn", "commandExecution"),
    item("final", "second-turn"),
  ];
  const before = JSON.stringify({ artifact, items });
  assert.equal(deliveryWorkAnchor(owner(items), items), "final");
  assert.equal(JSON.stringify({ artifact, items }), before);
  assert.equal(artifact.sourceTurnId, "first-turn");
  assert.equal(artifact.sourceItemId, "tool");
});

test("running, paused, awaiting and failed work never become a premature final delivery", () => {
  const items = [item("progress", "t"), item("tool", "t", "dynamicToolCall")];
  for (const status of [
    "starting",
    "running",
    "pausing",
    "paused",
    "awaiting_input",
    "failed",
    "recoverable",
  ] as const)
    assert.equal(deliveryWorkAnchor(owner(items, status), items), null, status);
});

test("partial and duplicate histories cannot nominate an older visible message", () => {
  const items = [
    item("older", "first-turn"),
    item("tool", "first-turn", "dynamicToolCall"),
    item("final", "second-turn"),
  ];
  const partial = items.slice(0, 2);
  assert.equal(deliveryWorkAnchor(owner(items), partial), null);
  assert.equal(
    deliveryWorkAnchor(owner(items), partial, [...partial, partial[0]]),
    null,
  );
  assert.equal(
    deliveryWorkAnchor(owner(items), partial, [
      ...partial,
      item("unrelated", "t", "agentMessage", { runId: "other" }),
    ]),
    null,
  );
  // Full evidence identifies the final reply, but never substitutes a loaded older one.
  assert.equal(deliveryWorkAnchor(owner(items), partial, items), null);
  assert.equal(deliveryWorkAnchor(owner(items), [items[2]], items), "final");
});

test("completion does not fall back to an older public message when the latest reply is unfinished", () => {
  const items = [
    item("older", "first-turn"),
    item("pending", "second-turn", "agentMessage", { status: "inProgress" }),
  ];
  assert.equal(deliveryWorkAnchor(owner(items), items), null);
  assert.equal(
    deliveryWorkAnchor({ id: "r", status: "completed", itemCount: 0 }, []),
    null,
  );
});

test("full work evidence determines the final public reply by recorded creation time", () => {
  const last = item("final", "second-turn", "agentMessage", {
    createdAt: "2026-11-03T10:01:00.000Z",
  });
  const first = item("progress", "first-turn");
  assert.equal(
    deliveryWorkAnchor(owner([last, first]), [first, last], [last, first]),
    "final",
  );
});

function change(
  id: string,
  path: string,
  turnId: string,
  content = "export const value = 1;\n",
) {
  return item(id, turnId, "fileChange", {
    details: JSON.stringify({
      changes: [{ path, kind: { type: "add" }, diff: content }],
    }),
  });
}

test("all eight changes survive a second native turn with no edits, independently of any artifact", () => {
  const changes = Array.from({ length: 8 }, (_, index) =>
    change(`file-${index}`, `src/file-${index}.ts`, "first-turn"),
  );
  const items = [
    ...changes,
    item("register", "first-turn", "dynamicToolCall"),
    item("check", "second-turn", "commandExecution"),
    item("register-again", "second-turn", "dynamicToolCall"),
    item("final", "second-turn"),
  ];
  const selected = deliveryChanges("r", items);
  assert.equal(activityFileIndex(selected).length, 8);
  assert.equal(deliveryWorkAnchor(owner(items), items), "final");
  assert.equal(
    selected.filter((entry) => entry.turnId === "first-turn").length,
    9,
  );
});

test("change scope excludes other work and unfinished evidence but keeps later snapshots of the same path", () => {
  const first = change("create", "src/a.ts", "first-turn");
  const latest = change(
    "updated",
    "src/a.ts",
    "second-turn",
    "export const value = 2;\n",
  );
  const items = [
    first,
    latest,
    { ...change("pending", "src/b.ts", "second-turn"), status: "inProgress" },
    { ...change("foreign", "src/c.ts", "second-turn"), runId: "other" },
  ];
  assert.deepEqual(
    deliveryChanges("r", items).map((entry) => entry.id),
    ["create", "updated"],
  );
  const files = activityFileIndex(deliveryChanges("r", items));
  assert.equal(files.length, 1);
  assert.equal(files[0].item.id, "updated");
  assert.equal(files[0].file.content, "export const value = 2;\n");
});

test("delivery placement separates a genuinely absent public reply from loading and unfinished replies", () => {
  const command = item("command", "first-turn", "commandExecution");
  const publicReply = item("public", "second-turn");
  const work = owner([command, publicReply]);
  assert.deepEqual(deliveryWorkPlacement(work, [command]), { kind: "loading" });
  assert.deepEqual(deliveryWorkPlacement(work, [command], [command, command]), {
    kind: "loading",
  });
  assert.deepEqual(deliveryWorkPlacement(owner([command]), [command]), {
    kind: "standalone",
  });
  assert.deepEqual(deliveryWorkPlacement(owner([]), []), {
    kind: "standalone",
  });
  assert.deepEqual(deliveryWorkPlacement(work, [command, publicReply]), {
    kind: "message",
    messageId: "public",
  });
  assert.equal(
    deliveryWorkPlacement(work, [command], [command, publicReply]),
    null,
  );
  assert.equal(
    deliveryWorkPlacement(work, [
      command,
      { ...publicReply, status: "inProgress" },
    ]),
    null,
  );
  assert.equal(
    deliveryWorkPlacement(owner([command], "running"), [command]),
    null,
  );
});
