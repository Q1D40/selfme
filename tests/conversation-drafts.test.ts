import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveWorkbenchBinding } from "../packages/contracts/src/workbenches.ts";
import { bidReviewSampleMaterials } from "../packages/contracts/src/professional-workbench-catalog.ts";
import {
  acknowledgeDraft,
  assignDraftProject,
  addDraftAttachments,
  findOrCreateDraft,
  draftExpertTools,
  initializeDrafts,
  type ConversationDrafts,
} from "../apps/studio/src/conversation-drafts.ts";

function ids() {
  let count = 0;
  return () => `test-${++count}`;
}

test("a workbench and an ordinary chat keep separate unsent drafts in the same project", () => {
  const create = ids();
  const binding = resolveWorkbenchBinding("bid-preparation")!;
  const regular = findOrCreateDraft({}, "project", undefined, create);
  regular.drafts[regular.draftKey].text = "原草稿";
  const prepared = findOrCreateDraft(
    regular.drafts,
    "project",
    regular.draftKey,
    create,
    binding,
  );
  assert.notEqual(prepared.draftKey, regular.draftKey);
  const draft = prepared.drafts[prepared.draftKey];
  assert.equal(draft.text, "");
  assert.equal(draft.workbenchId, binding.id);
  assert.equal(
    draft.expertIds,
    undefined,
    "new drafts inherit the current workbench roster until explicitly changed",
  );
  assert.equal(draft.permissionMode, undefined);
  assert.equal(draft.toolOverride, undefined);
  draft.text = "核对澄清公告";
  draft.expertIds = [];
  const restored = initializeDrafts(
    JSON.parse(JSON.stringify(prepared.drafts)),
    {
      currentKey: prepared.draftKey,
      projectId: "project",
      createId: create,
    },
  );
  const other = findOrCreateDraft(
    restored.drafts,
    "project",
    restored.draftKey,
    create,
  );
  assert.equal(other.draftKey, regular.draftKey);
  assert.equal(other.drafts[other.draftKey].text, "原草稿");
  const reopened = findOrCreateDraft(
    other.drafts,
    "project",
    other.draftKey,
    create,
    binding,
  );
  assert.deepEqual(reopened.drafts[reopened.draftKey], draft);
  assert.equal(reopened.draftKey, prepared.draftKey);
  assert.notEqual(
    findOrCreateDraft(restored.drafts, null, undefined, create, binding)
      .draftKey,
    prepared.draftKey,
  );
});

test("draft permission choices persist with their owner and never become defaults for another draft", () => {
  const next = ids(),
    a = findOrCreateDraft({}, "project-a", null, next);
  a.drafts[a.draftKey] = {
    ...a.drafts[a.draftKey],
    permissionScope: "conversation",
    permissionMode: "full-access",
    permissionConfirmed: true,
  };
  const b = findOrCreateDraft(a.drafts, "project-b", a.draftKey, next);
  assert.equal(b.drafts[b.draftKey].permissionMode, undefined);
  const restored = initializeDrafts(JSON.parse(JSON.stringify(b.drafts)), {
    projectId: "project-a",
    currentKey: a.draftKey,
    createId: next,
  });
  assert.equal(restored.drafts[a.draftKey].permissionMode, "full-access");
  assert.equal(restored.drafts[a.draftKey].permissionConfirmed, true);
  assert.equal(restored.drafts[b.draftKey].permissionMode, undefined);
  const reassigned = assignDraftProject(
    restored.drafts,
    a.draftKey,
    "project-b",
  );
  assert.equal(reassigned[a.draftKey].permissionMode, "full-access");
  assert.equal(reassigned[b.draftKey].permissionMode, undefined);
});

test("unsent role tool choices persist per draft and only invited experts go into the first message", () => {
  const saved = {
    "draft:untouched": { projectId: "p", text: "" },
    "draft:prepared": {
      projectId: "p",
      text: "",
      toolOverride: "qwen",
      modelOverride: "qwen/test",
      tuningOverride: { effort: "high" },
      expertTuningOverrides: {
        research: { effort: "low", speed: "priority" },
        verification: { effort: "inherit" },
        invalid: { effort: "high" },
        removed: { speed: "default" },
      },
      expertModelOverrides: {
        research: "claude-mini",
        verification: "invalid model",
        invalid: "wrong",
        removed: "other",
      },
      expertToolOverrides: {
        research: "claude",
        verification: "kimi",
        invalid: "missing-tool",
        "bad id": "codex",
      },
    },
  };
  const selection = initializeDrafts(saved, { projectId: "p" });
  assert.equal(selection.draftKey, "draft:prepared");
  const draft = selection.drafts[selection.draftKey];
  assert.equal(draft.toolOverride, "qwen");
  assert.equal(draft.modelOverride, "qwen/test");
  assert.deepEqual(draft.tuningOverride, { effort: "high" });
  assert.deepEqual(draft.expertTuningOverrides, {
    research: { effort: "low", speed: "priority" },
  });
  assert.equal(
    draftExpertTools(draft.expertTuningOverrides, ["verification"]),
    undefined,
  );
  assert.deepEqual(draft.expertModelOverrides, { research: "claude-mini" });
  assert.deepEqual(draft.expertToolOverrides, {
    research: "claude",
    verification: "kimi",
  });
  assert.deepEqual(draftExpertTools(draft.expertToolOverrides, ["research"]), {
    research: "claude",
  });
  assert.equal(draftExpertTools(draft.expertToolOverrides, []), undefined);
  assert.equal(selection.drafts["draft:untouched"].toolOverride, undefined);
});

test("imported draft choices cannot manufacture full-access confirmation or unknown permission modes", () => {
  const next = ids();
  const restored = initializeDrafts(
    {
      "draft:a": {
        text: "a",
        permissionScope: "conversation",
        permissionMode: "full-access",
        permissionConfirmed: "yes",
      },
      "draft:b": {
        text: "b",
        permissionMode: "unknown",
        permissionConfirmed: true,
      },
    },
    { projectId: null, currentKey: "draft:a", createId: next },
  );
  assert.equal(restored.drafts["draft:a"].permissionMode, "full-access");
  assert.equal(restored.drafts["draft:a"].permissionConfirmed, false);
  assert.equal(restored.drafts["draft:b"].permissionMode, undefined);
  assert.equal(restored.drafts["draft:b"].permissionConfirmed, undefined);
});

test("unsent permissions apply to a whole conversation only after a shared choice", () => {
  const raw = {
    "draft:old": {
      text: "",
      permissionMode: "full-access",
      permissionConfirmed: true,
      permissionToolId: "codex",
      submission: {
        command: {
          type: "conversation.start",
          commandId: crypto.randomUUID(),
          text: "开始",
          permissionMode: "full-access",
          permissionConfirmed: true,
        },
        draftText: "开始",
        attachments: [],
        state: "unconfirmed",
      },
    },
    "draft:plan": {
      text: "",
      permissionMode: "plan",
      permissionToolId: "claude",
    },
    "draft:new": {
      text: "",
      permissionMode: "auto-edit",
      permissionScope: "conversation",
    },
  };
  const { drafts } = initializeDrafts(raw, { projectId: null });
  assert.equal(drafts["draft:old"].permissionMode, "on-request");
  assert.equal(drafts["draft:old"].permissionConfirmed, false);
  const pending = drafts["draft:old"].submission?.command;
  assert.ok(pending?.type === "conversation.start");
  assert.equal(pending.permissionMode, "on-request");
  assert.equal(
    pending.commandId,
    raw["draft:old"].submission.command.commandId,
  );
  assert.equal(pending.permissionConfirmed, false);
  assert.equal(drafts["draft:plan"].permissionMode, "plan");
  assert.equal(drafts["draft:new"].permissionMode, "auto-edit");
  assert.deepEqual(
    initializeDrafts(drafts, { projectId: null }).drafts,
    drafts,
  );
});

test("acknowledging a first message does not carry its elevated permission into a fresh hidden draft", () => {
  const drafts: ConversationDrafts = {
    "draft:a": {
      text: "开始",
      projectId: "project-a",
      permissionMode: "full-access",
      permissionConfirmed: true,
    },
  };
  const next = acknowledgeDraft(
    drafts,
    "draft:a",
    "conversation:saved",
    "开始",
    [],
  );
  assert.equal(next["draft:a"].permissionMode, undefined);
  assert.equal(next["draft:a"].permissionConfirmed, undefined);
  assert.equal(next["conversation:saved"].permissionMode, undefined);
  assert.equal(next["draft:a"].projectId, "project-a");
});

test("new conversations reuse only their own project's hidden draft, never another project's contents", () => {
  const next = ids();
  const a = findOrCreateDraft({}, "project-a", null, next);
  a.drafts[a.draftKey] = {
    ...a.drafts[a.draftKey],
    text: "A的想法",
    attachments: ["/a.png"],
  };
  const b = findOrCreateDraft(a.drafts, "project-b", a.draftKey, next);
  assert.notEqual(b.draftKey, a.draftKey);
  assert.deepEqual(b.drafts[b.draftKey], { text: "", projectId: "project-b" });
  assert.deepEqual(b.drafts[a.draftKey], {
    text: "A的想法",
    attachments: ["/a.png"],
    projectId: "project-a",
  });
  const repeated = findOrCreateDraft(b.drafts, "project-a", b.draftKey, next);
  assert.equal(repeated.draftKey, a.draftKey);
  assert.equal(repeated.drafts, b.drafts);
  const independent = findOrCreateDraft(b.drafts, null, b.draftKey, next);
  assert.notEqual(independent.draftKey, b.draftKey);
  assert.equal(independent.drafts[independent.draftKey].projectId, null);
  assert.equal(
    findOrCreateDraft(independent.drafts, null, independent.draftKey, next)
      .draftKey,
    independent.draftKey,
  );
});

test("assigning a draft into an owner with another draft preserves both identities, text, files and pending receipt", () => {
  const before: ConversationDrafts = {
    "draft:first": {
      text: "原项目的草稿",
      projectId: "a",
      attachments: ["/a.md"],
      pendingText: "先前已请求的消息",
      pendingId: "pending-a",
    },
    "draft:second": {
      text: "目标项目的草稿",
      projectId: "b",
      attachments: ["/b.md"],
    },
    "conversation:saved": { text: "已保存对话里的补充" },
  };
  const serialized = JSON.stringify(before);
  const moved = assignDraftProject(before, "draft:first", "b");
  assert.equal(moved["draft:first"].projectId, "b");
  assert.equal(moved["draft:first"].pendingId, "pending-a");
  assert.deepEqual(moved["draft:first"].attachments, ["/a.md"]);
  assert.equal(moved["draft:second"], before["draft:second"]);
  assert.equal(
    findOrCreateDraft(moved, "b", "draft:first").draftKey,
    "draft:first",
  );
  assert.equal(
    findOrCreateDraft(moved, "b", "draft:second").draftKey,
    "draft:second",
  );
  assert.equal(JSON.stringify(before), serialized);
  const detached = assignDraftProject(moved, "draft:first", null);
  assert.deepEqual(detached["draft:first"], {
    ...moved["draft:first"],
    projectId: null,
  });
  assert.equal(assignDraftProject(before, "conversation:saved", "b"), before);
});

test("initialization migrates each legacy slot without merging or losing drafts, attachments or receipt identity", () => {
  const previous = {
    new: {
      text: "原来的当前草稿",
      attachments: ["/current.png"],
      pendingText: "请求正文",
      pendingId: "receipt",
    },
    "new:a": { text: "早期项目A草稿", attachments: ["/a.txt"] },
    "new:": { text: "无项目草稿" },
    b: { text: "最早版本项目B草稿" },
    "draft:kept": { text: "已有稳定草稿", projectId: "c" },
    "conversation:old": { text: "已有对话草稿", attachments: ["/old.md"] },
  };
  const serialized = JSON.stringify(previous);
  const migrated = initializeDrafts(previous, {
    projectId: "last-selected",
    createId: ids(),
  });
  assert.equal(Object.keys(migrated.drafts).length, 6);
  assert.deepEqual(migrated.drafts[migrated.draftKey], {
    ...previous.new,
    projectId: "last-selected",
  });
  for (const key of ["new", "new:a", "new:", "b"])
    assert.equal(Object.hasOwn(migrated.drafts, key), false);
  assert.deepEqual(migrated.drafts["draft:kept"], previous["draft:kept"]);
  assert.deepEqual(
    migrated.drafts["conversation:old"],
    previous["conversation:old"],
  );
  assert.equal(
    Object.values(migrated.drafts).find(
      (draft) => draft.text === "早期项目A草稿",
    )?.projectId,
    "a",
  );
  assert.equal(
    Object.values(migrated.drafts).find((draft) => draft.text === "无项目草稿")
      ?.projectId,
    null,
  );
  assert.equal(
    Object.values(migrated.drafts).find(
      (draft) => draft.text === "最早版本项目B草稿",
    )?.projectId,
    "b",
  );
  assert.equal(JSON.stringify(previous), serialized);
  const restarted = initializeDrafts(migrated.drafts, {
    projectId: "other",
    currentKey: migrated.draftKey,
    createId: ids(),
  });
  assert.equal(restarted.draftKey, migrated.draftKey);
  assert.deepEqual(restarted.drafts, migrated.drafts);
});

test("migration recovers an explicit legacy selected key, tolerates malformed storage and never overwrites a colliding ID", () => {
  const migrated = initializeDrafts(
    {
      "draft:fixed": { text: "保留", projectId: "a" },
      "new:b": { text: "迁移", attachments: ["/b.md", null] },
    },
    { projectId: "a", currentKey: "new:b", createId: () => "fixed" },
  );
  assert.equal(migrated.draftKey, "draft:fixed:1");
  assert.deepEqual(migrated.drafts["draft:fixed"], {
    text: "保留",
    projectId: "a",
  });
  assert.deepEqual(migrated.drafts[migrated.draftKey], {
    text: "迁移",
    attachments: ["/b.md"],
    projectId: "b",
  });
  for (const invalid of [null, [], "old", { broken: null }]) {
    const result = initializeDrafts(invalid, {
      projectId: null,
      createId: () => "empty",
    });
    assert.deepEqual(result.drafts[result.draftKey], {
      text: "",
      projectId: null,
    });
  }
});

test("an acknowledged first message leaves its empty hidden slot owned by the same project and carries later edits to the saved conversation", () => {
  const drafts: ConversationDrafts = {
    "draft:a": {
      text: "发送后继续写的补充",
      projectId: "a",
      attachments: ["/sent.md", "/later.png"],
      pendingId: "request",
    },
    "draft:b": {
      text: "另一个项目未发送",
      projectId: "b",
      attachments: ["/b.md"],
    },
  };
  const result = acknowledgeDraft(
    drafts,
    "draft:a",
    "conversation:accepted",
    "第一条消息",
    ["/sent.md"],
  );
  assert.deepEqual(result["conversation:accepted"], {
    text: "发送后继续写的补充",
    attachments: ["/later.png"],
  });
  assert.deepEqual(result["draft:a"], { text: "", projectId: "a" });
  assert.equal(result["draft:b"], drafts["draft:b"]);
  assert.equal(findOrCreateDraft(result, "a").draftKey, "draft:a");
  const independent = acknowledgeDraft(
    { "draft:none": { text: "已发送", projectId: null } },
    "draft:none",
    "conversation:independent",
    "已发送",
    [],
  );
  assert.deepEqual(independent["draft:none"], { text: "", projectId: null });
});

test("first-message acknowledgement carries edits and newly attached files to the actual conversation", () => {
  const drafts = {
    new: {
      text: "刚刚补充的想法",
      attachments: ["/sent.md", "/new.png"],
      pendingId: "receipt",
    },
    other: { text: "另一段未发送的内容" },
  };
  const result = acknowledgeDraft(
    drafts,
    "new",
    "conversation:accepted",
    "原来的消息",
    ["/sent.md"],
  );
  assert.deepEqual(result["conversation:accepted"], {
    text: "刚刚补充的想法",
    attachments: ["/new.png"],
  });
  assert.deepEqual(result.new, { text: "" });
  assert.deepEqual(result.other, drafts.other);
  assert.equal(drafts.new.pendingId, "receipt");
});

test("acknowledgement clears only accepted input and does not recreate attachments removed while sending", () => {
  const result = acknowledgeDraft(
    { existing: { text: "已发送", attachments: [] } },
    "existing",
    "existing",
    "已发送",
    ["/removed.md"],
  );
  assert.deepEqual(result.existing, { text: "", attachments: [] });
});

test("adding local files keeps the selected examples and invalidates a retry only when the draft changes", () => {
  const draft = {
    text: "Compare my two versions",
    workbenchId: "bid-preparation",
    projectId: "project",
    attachments: ["/mine/old.md"],
    sampleMaterials: bidReviewSampleMaterials,
    pendingId: "retry",
    pendingText: "last attempt",
  };
  assert.equal(addDraftAttachments(draft, []), draft);
  assert.equal(addDraftAttachments(draft, ["/mine/old.md"]), draft);
  const next = addDraftAttachments(draft, [
    "/mine/投标初稿.docx",
    "/mine/old.md",
    "/mine/投标初稿.docx",
  ]);
  assert.deepEqual(next.sampleMaterials, bidReviewSampleMaterials);
  assert.deepEqual(next.attachments, ["/mine/old.md", "/mine/投标初稿.docx"]);
  assert.equal(next.pendingId, undefined);
  assert.equal(next.pendingText, undefined);
  assert.equal(next.text, draft.text);
  assert.equal(next.workbenchId, draft.workbenchId);
  const retained = bidReviewSampleMaterials.slice(1);
  const edited = addDraftAttachments({ ...next, sampleMaterials: retained }, [
    "/mine/prices.xlsx",
  ]);
  assert.deepEqual(edited.sampleMaterials, retained);
  assert.deepEqual(edited.attachments, [
    ...next.attachments!,
    "/mine/prices.xlsx",
  ]);
});

test("a local sample and a picked file share one card only when they refer to the same path", () => {
  const sample = {
    kind: "file" as const,
    path: "C:\\sample\\prices.xlsx",
    label: "prices.xlsx",
  };
  const draft = {
    text: "Compare",
    sampleMaterials: [sample],
    pendingId: "retry",
  };
  assert.equal(addDraftAttachments(draft, ["c:/sample/prices.xlsx"]), draft);
  const other = addDraftAttachments(draft, [
    sample.path,
    "C:/mine/prices.xlsx",
  ]);
  assert.deepEqual(other.attachments, ["C:/mine/prices.xlsx"]);
  assert.deepEqual(other.sampleMaterials, [sample]);
  const reselected = addDraftAttachments({ ...other, sampleMaterials: [] }, [
    sample.path,
  ]);
  assert.deepEqual(reselected.attachments, [
    "C:/mine/prices.xlsx",
    sample.path,
  ]);
  assert.deepEqual(reselected.sampleMaterials, []);
});
