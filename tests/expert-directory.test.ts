import assert from "node:assert/strict";
import { test } from "node:test";
import {
  expertDirectoryGroups,
  expertDirectorySections,
  type ExpertDirectoryCategory,
} from "../apps/studio/src/expert-directory.ts";
import {
  agentRoles,
  type AgentRole,
} from "../packages/contracts/src/agent-roles.ts";

const originals = agentRoles(null).experts;
const designer = originals.find((role) => role.builtin === "visual-design")!;
const custom: AgentRole = {
  id: "visual-design",
  name: "海报复核员",
  summary: "指出交通信息是否齐全。",
  instructions: "只检查负责人已授权的样例。",
  tool: "inherit",
};
const copy: AgentRole = {
  ...custom,
  id: "secretary",
  sourceRoleId: "documentation",
  name: "会议记录员",
  legacyAlias: "Meeting clerk",
  summary: "整理当天的决议。",
};

test("every preset appears once by purpose, including a preset with a migrated ID", () => {
  const migrated = { ...designer, id: "selfme-visual-design" };
  const mixed = [
    ...originals.filter((role) => role !== designer),
    migrated,
    custom,
    copy,
  ];
  const groups = expertDirectorySections(mixed, "");
  assert.deepEqual(
    groups.map((group) => group.title),
    ["梳理与判断", "构思与制作", "检查与改进", "自定义专家"],
  );
  assert.deepEqual(
    groups.map((group) => group.roles.length),
    [5, 6, 4, 2],
  );
  assert.deepEqual(
    groups.flatMap((group) => group.roles.map((role) => role.id)).sort(),
    mixed.map((role) => role.id).sort(),
  );
  assert.ok(groups[1].roles.includes(migrated));
  assert.deepEqual(groups[3].roles, [custom, copy]);
  const navigation = expertDirectoryGroups(mixed);
  assert.deepEqual(
    navigation.map(({ id, roles }) => [id, roles.length]),
    [
      ["all", 17],
      ["assessment", 5],
      ["creation", 6],
      ["review", 4],
      ["custom", 2],
    ],
  );
  for (const category of navigation.slice(1)) {
    assert.deepEqual(expertDirectorySections(mixed, " ", category.id), [
      { roles: category.roles },
    ]);
  }
  assert.deepEqual(expertDirectorySections(originals, "", "custom"), []);
});

test("directory searches match names, aliases and responsibilities in both languages", () => {
  const roles = [...originals, copy];
  const find = (query: string, category: ExpertDirectoryCategory = "all") =>
    expertDirectorySections(roles, query, category).flatMap((group) => {
      assert.equal(group.title, undefined);
      return group.roles.map((role) => role.id);
    });
  assert.deepEqual(find("配色"), ["visual-design"]);
  assert.deepEqual(find("  ＣＯＬＯＲ  "), ["visual-design"]);
  assert.deepEqual(find("返工"), ["workflow-improvement"]);
  assert.deepEqual(find(" rework "), ["workflow-improvement"]);
  assert.deepEqual(find("Visual designer"), ["visual-design"]);
  assert.deepEqual(find("Meeting clerk", "custom"), ["secretary"]);
  assert.deepEqual(find("决议", "custom"), ["secretary"]);
  assert.deepEqual(find("配色", "creation"), ["visual-design"]);
  assert.deepEqual(find("配色", "review"), []);
  assert.deepEqual(find("返工", "review"), ["workflow-improvement"]);
  assert.deepEqual(find("配色", "custom"), []);
  assert.deepEqual(find("决议", "creation"), []);
  assert.deepEqual(find("只检查负责人已授权"), []);
});
