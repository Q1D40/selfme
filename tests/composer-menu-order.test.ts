import assert from "node:assert/strict";
import { test } from "node:test";
import {
  quickMentionMembers,
  searchComposerChoices,
} from "../apps/studio/src/composer-menu-order.ts";

const joined = [
  "research",
  "design",
  "implementation",
  "review",
  "writing",
].map((roleId) => ({ roleId }));

test("up to three joined experts keep their positions after being mentioned", () => {
  for (const count of [0, 1, 2, 3]) {
    const members = joined.slice(0, count);
    assert.deepEqual(
      quickMentionMembers(members, ["implementation", "design"]),
      members,
    );
  }
});

test("the three shortcuts use current members, filling unused slots in join order", () => {
  const recent = ["removed", "review", "review", "writing", "SelfMe"];
  assert.deepEqual(quickMentionMembers(joined, recent), [
    joined[3],
    joined[4],
    joined[0],
  ]);
  assert.deepEqual(quickMentionMembers(joined, []), joined.slice(0, 3));
  assert.deepEqual(
    quickMentionMembers(joined, ["removed"]),
    joined.slice(0, 3),
  );
  assert.deepEqual(
    joined.map((member) => member.roleId),
    ["research", "design", "implementation", "review", "writing"],
  );
});

test("typing an inline name prioritizes exact, prefix and substring matches over metadata", () => {
  const choices = [
    { label: "研究员", detail: "协助 UI", group: "对话成员" },
    { label: "Review UI", group: "对话成员" },
    { label: "UI Designer", group: "对话成员" },
    { label: "UI", group: "专家" },
    { label: "UI Writer", group: "专家" },
    { label: "报告", group: "材料" },
  ];
  const find = (inline: boolean) =>
    searchComposerChoices(choices, "Ｕｉ", (key) => key, inline);
  assert.deepEqual(find(true), [
    choices[3],
    choices[2],
    choices[4],
    choices[1],
    choices[0],
  ]);
  assert.deepEqual(find(false), choices.slice(0, 5));
});
