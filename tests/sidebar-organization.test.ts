import assert from "node:assert/strict";
import test from "node:test";
import {
  orderSidebarEntries,
  projectDropTarget,
  validSidebarDrop,
  sidebarDropBefore,
} from "../apps/studio/src/sidebar-organization.ts";

const record = (
  id: string,
  options: {
    manualOrder?: number;
    pinnedOrder?: number;
    updatedAt?: string;
    pinnedAt?: string;
  } = {},
) => ({ id, createdAt: "2026-01-01T00:00:00Z", ...options });
test("manual and recent views preserve a separate durable manual order", () => {
  const entries = [
    {
      kind: "conversation" as const,
      record: record("a", { manualOrder: 1, updatedAt: "2026-04-01" }),
    },
    {
      kind: "conversation" as const,
      record: record("b", { manualOrder: 0, updatedAt: "2026-02-01" }),
    },
  ];
  assert.deepEqual(
    orderSidebarEntries(entries, "conversations").map((x) => x.record.id),
    ["b", "a"],
  );
  assert.deepEqual(
    orderSidebarEntries(entries, "conversations", {
      sort: { conversations: "recent" },
    }).map((x) => x.record.id),
    ["a", "b"],
  );
  assert.deepEqual(
    entries.map((x) => x.record.id),
    ["a", "b"],
  );
});
test("mixed pin ordering uses pinnedOrder, independent of ordinary manualOrder", () => {
  const entries = [
    {
      kind: "project" as const,
      record: record("p", { manualOrder: 0, pinnedOrder: 1 }),
    },
    {
      kind: "conversation" as const,
      record: record("c", { manualOrder: 7, pinnedOrder: 0 }),
    },
  ];
  assert.deepEqual(
    orderSidebarEntries(entries, "pinned").map((x) => x.record.id),
    ["c", "p"],
  );
});
test("dropping below an expanded pinned project sorts after the whole branch", () => {
  const result = projectDropTarget(
    { kind: "conversation", id: "c" },
    { id: "p", pinnedAt: "2026-04-01" },
    { offset: 199, height: 200, headingOffset: 199, headingHeight: 38 },
  );
  assert.deepEqual(result, {
    scope: "pinned",
    targetKey: "project:p",
    after: true,
  });
});
test("a project heading accepts membership while its expanded interior remains dedicated to child rows", () => {
  const source = { kind: "conversation" as const, id: "c" },
    project = { id: "p" };
  assert.deepEqual(
    projectDropTarget(source, project, {
      offset: 20,
      height: 200,
      headingOffset: 20,
      headingHeight: 38,
    }),
    { scope: "conversations:p", projectId: "p" },
  );
  assert.equal(
    projectDropTarget(source, project, {
      offset: 80,
      height: 200,
      headingOffset: 80,
      headingHeight: 38,
    }),
    null,
  );
});
test("projects cannot be placed into conversation groups and rows cannot target themselves", () => {
  assert.equal(
    validSidebarDrop({ kind: "project", id: "p" }, { scope: "conversations" }),
    false,
  );
  assert.equal(
    validSidebarDrop({ kind: "conversation", id: "c" }, { scope: "projects" }),
    false,
  );
  assert.equal(
    validSidebarDrop(
      { kind: "conversation", id: "c" },
      { scope: "pinned", targetKey: "conversation:c" },
    ),
    false,
  );
  assert.equal(
    validSidebarDrop(
      { kind: "conversation", id: "c" },
      { scope: "pinned", targetKey: "project:p" },
    ),
    true,
  );
});

test("drop positions use visible neighbors and exclude the dragged source", () => {
  const keys = ["conversation:c", "project:p", "conversation:d"];
  assert.equal(
    sidebarDropBefore(keys, "conversation:c", "project:p", true),
    "conversation:d",
  );
  assert.equal(
    sidebarDropBefore(keys, "conversation:c", "project:p", false),
    "project:p",
  );
  assert.equal(
    sidebarDropBefore(keys, "conversation:c", undefined, false, true),
    "project:p",
  );
  assert.equal(
    sidebarDropBefore(keys, "conversation:c", "conversation:d", true),
    null,
  );
});
