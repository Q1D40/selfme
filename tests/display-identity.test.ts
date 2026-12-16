import assert from "node:assert/strict";
import test from "node:test";
import {
  projectMeta,
  conversationHint,
} from "../packages/contracts/src/display-identity.ts";
import type {
  Conversation,
  Project,
} from "../packages/contracts/src/contracts.ts";
const date = "2026-11-01T00:00:00.000Z";
const project = (
  id: string,
  directories: string[],
  displayNumber = 1,
): Project & { displayNumber: number } => ({
  id,
  name: "Atlas",
  path: directories[0] ?? "",
  directories,
  displayNumber,
  createdAt: date,
});
const conversation = (
  id: string,
  createdAt = date,
  projectId: string | null = "p",
  displayNumber = 1,
): Conversation & { displayNumber: number } => ({
  id,
  title: "Next step",
  projectId,
  threadId: null,
  createdAt,
  updatedAt: date,
  displayNumber,
});
test("project identities inspect all peer directories instead of only the first path", () => {
  const a = project("a", ["/work/shared", "/work/mobile"]),
    b = project("b", ["/work/shared", "/work/server"]);
  assert.equal(projectMeta(a, [a, b]), "…/mobile");
  assert.equal(projectMeta(b, [a, b]), "…/server");
  assert.equal(projectMeta(a, [a]), "");
});
test("full directory collisions use durable display numbers, including directory-free projects", () => {
  const a = project("a", ["/work/shared", "/work/docs"], 4),
    b = project("b", ["/work/shared", "/work/docs"], 9);
  assert.equal(projectMeta(a, [a, b]), "2 个关联目录 · #4");
  const c = project("c", [], 14),
    d = project("d", [], 15);
  assert.equal(projectMeta(c, [c, d]), "暂无关联目录 · #14");
});
test("Windows paths normalize separators, segments and casing for identity comparison", () => {
  const a = project("a", ["C:\\work\\repo\\.\\src\\.."], 2),
    b = project("b", ["c:/WORK/repo"], 3);
  assert.equal(projectMeta(a, [a, b]), "C:/work/repo · #2");
});
test("same conversation titles in separate projects need no extra identity hint", () => {
  const a = conversation("a", date, "pa"),
    b = conversation("b", date, "pb");
  assert.equal(conversationHint(a, [a, b]), "");
});
test("a unique real user message takes priority over timestamps", () => {
  const a = conversation("a"),
    b = conversation("b");
  const runs = [
    {
      id: "r1",
      conversationId: "a",
      inputs: [
        {
          id: "i1",
          runId: "r1",
          text: "Focus on keyboard access",
          kind: "supplement" as const,
          revision: 1,
          delivery: "delivered" as const,
          createdAt: date,
        },
      ],
    },
    {
      id: "r2",
      conversationId: "b",
      inputs: [
        {
          id: "i2",
          runId: "r2",
          text: "Focus on the mobile layout",
          kind: "supplement" as const,
          revision: 1,
          delivery: "delivered" as const,
          createdAt: date,
        },
      ],
    },
  ];
  assert.equal(conversationHint(a, [a, b], runs), "Focus on keyboard access");
});
test("timestamp precision increases only as needed before stable-number fallback", () => {
  const a = conversation("a", date, "p", 3),
    b = conversation("b", "2026-11-01T00:00:01.000Z", "p", 4);
  assert.match(
    conversationHint(a, [a, b]),
    /^创建于 \d{4}-\d\d-\d\d \d\d:\d\d:00$/,
  );
  const c = conversation("c", "2026-11-01T00:00:00.001Z", "p", 5);
  assert.match(conversationHint(a, [a, c]), /\.000$/);
  const d = conversation("d", date, "p", 6);
  assert.equal(conversationHint(a, [a, d]), "记录 #3");
});
