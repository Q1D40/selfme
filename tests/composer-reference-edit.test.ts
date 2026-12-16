import { test } from "node:test";
import assert from "node:assert/strict";
import {
  detachDraftExpert,
  editRoleMentions,
  expertMentionQuery,
  renameDraftMentions,
  roleMentionsIn,
  scanRoleMentions,
} from "../apps/studio/src/role-mentions.tsx";
import {
  referenceToken,
  validComposerReferences,
  type ComposerReferenceSource,
} from "../packages/contracts/src/composer-references.ts";

test("removing a draft recipient leaves names as prose, preserves citations and other role identities", () => {
  const roles = [
    { id: "research", name: "Ava" },
    { id: "review", name: "Cole" },
  ];
  const source: ComposerReferenceSource = {
    kind: "artifact",
    id: "a",
    label: "Draft @Ava",
  };
  const token = referenceToken(source);
  const text = "@Ava " + token + " ask @Cole and ＠Ava";
  const start = text.indexOf(token);
  const draft = detachDraftExpert(
    {
      text,
      expertIds: ["research", "review"],
      invitedExpertIds: ["research"],
      expertToolOverrides: { research: "claude", review: "codex" },
      pendingId: "old",
      references: [{ start, end: start + token.length, source }],
    },
    "research",
    roles,
  );
  assert.equal(draft.text, "Ava " + token + " ask @Cole and Ava");
  assert.deepEqual(
    draft.roleMentions?.map((r) => [
      r.roleId,
      draft.text.slice(r.start, r.end),
    ]),
    [["review", "@Cole"]],
  );
  assert.ok(validComposerReferences(draft.text, draft.references!));
  assert.equal(draft.expertIds?.join(), "review");
  assert.deepEqual(draft.invitedExpertIds, []);
  assert.deepEqual(draft.expertToolOverrides, { review: "codex" });
  assert.equal(draft.pendingId, undefined);
  const live = roleMentionsIn(draft.text, roles, draft.roleMentions).filter(
    (m) =>
      !draft.references?.some((ref) => m.start < ref.end && ref.start < m.end),
  );
  assert.deepEqual(live, draft.roleMentions);
});

test("removing either of two identically titled citations keeps the other source identity", () => {
  const first: ComposerReferenceSource = {
    kind: "artifact",
    id: "a",
    label: "README.md",
  };
  const second = { ...first, id: "b" };
  const token = referenceToken(first);
  const refs = [
    { start: 0, end: token.length, source: first },
    { start: token.length, end: token.length * 2, source: second },
  ];
  for (const [caret, expected] of [
    [0, second],
    [token.length, first],
  ] as const) {
    const next = editRoleMentions(token + token, token, refs, caret);
    assert.deepEqual(next, [{ start: 0, end: token.length, source: expected }]);
    assert.ok(validComposerReferences(token, next));
  }
});

test("inline @ opens before or between words and accepts names, paths and full-width input", () => {
  for (const typed of [
    "@",
    "＠",
    "@release notes",
    "@src/ui.tsx",
    "＠网页",
    "@a-missing-item",
  ]) {
    const prefix = "顺便问下";
    const text = prefix + typed + "，然后继续";
    const end = prefix.length + typed.length;
    assert.deepEqual(expertMentionQuery(text, end), {
      query: typed.slice(1),
      start: prefix.length,
      end,
    });
  }
});

test("literal email addresses, finished sentences and existing reference tokens stay plain", () => {
  for (const text of [
    "q1d40@example.org",
    "mail+work＠example.org",
    "@上一句。继续说",
    "@下一行\n继续",
    "@ 继续",
  ]) {
    assert.equal(expertMentionQuery(text, text.length), undefined);
  }
  const reference = "〔file@v1.md〕";
  const start = reference.indexOf("@");
  assert.equal(
    expertMentionQuery(reference, start + 1, [
      { start: 0, end: reference.length },
    ]),
    undefined,
  );
});

test("writing after a chosen mention stays in the message and a second @ can start immediately", () => {
  const name = "@SelfMe";
  const occupied = [{ start: 0, end: name.length }];
  const prose = name + " 继续之前的对话";
  assert.equal(expertMentionQuery(prose, prose.length, occupied), undefined);
  for (const separator of ["", " ", "，"]) {
    const start = name.length + separator.length;
    const text = name + separator + "@整理";
    assert.deepEqual(expertMentionQuery(text, text.length, occupied), {
      query: "整理",
      start,
      end: text.length,
    });
  }
});

test("same-source members can be mentioned separately, and a shared source name requires a choice", () => {
  const base = {
    id: "verification",
    name: "验收专家",
    builtin: "verification" as const,
  };
  const second = {
    ...base,
    id: "second",
    member: { expertId: base.id, ordinal: 2 },
  };
  assert.equal(
    expertMentionQuery("@验收专家 ", 6, [], [base, second])?.query,
    "验收专家 ",
  );
  assert.equal(
    expertMentionQuery("@验收专家 看", 7, [], [base, second]),
    undefined,
  );
  assert.deepEqual(
    roleMentionsIn("@验收专家 2 看签章", [base, second]).map(
      ({ roleId }) => roleId,
    ),
    [second.id],
  );
  const roles = [
    { ...base, member: { expertId: base.id, alias: "报价验收" } },
    { ...second, member: { ...second.member, alias: "签署验收" } },
  ];
  const uncertain = scanRoleMentions("请 @验收专家 看一下", roles);
  assert.deepEqual(uncertain.mentions, []);
  assert.deepEqual(uncertain.ambiguous, [
    { start: 2, end: 7, roleIds: [base.id, second.id] },
  ]);
  assert.deepEqual(
    roleMentionsIn("@报价验收 核对价格，＠签署验收 检查签章", roles).map(
      ({ roleId }) => roleId,
    ),
    [base.id, second.id],
  );
  assert.deepEqual(
    roleMentionsIn("请 @验收专家 看一下", roles, [
      { roleId: second.id, start: 2, end: 7 },
    ]),
    [{ roleId: second.id, start: 2, end: 7 }],
  );
});

test("renaming an unsent mention keeps the other member and the attachment citation bound", () => {
  const roles = [
    { id: "first", name: "报价验收" },
    { id: "second", name: "签署验收" },
  ];
  const source: ComposerReferenceSource = {
    kind: "artifact",
    id: "file",
    label: "报价.pdf",
  };
  const token = referenceToken(source);
  const text = `@报价验收 ${token}，请 @签署验收 配合。`;
  const start = text.indexOf(token);
  const changed = renameDraftMentions(
    { text, references: [{ start, end: start + token.length, source }] },
    "first",
    "报价与税费",
    roles,
  );
  assert.equal(changed.text, `@报价与税费 ${token}，请 @签署验收 配合。`);
  assert.deepEqual(
    changed.roleMentions?.map((mark) => [
      mark.roleId,
      changed.text.slice(mark.start, mark.end),
    ]),
    [
      ["first", "@报价与税费"],
      ["second", "@签署验收"],
    ],
  );
  assert.ok(validComposerReferences(changed.text, changed.references!));
});
