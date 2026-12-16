import { test } from "node:test";
import assert from "node:assert/strict";
import {
  acknowledgeDraft,
  assignDraftProject,
  findOrCreateDraft,
  initializeDrafts,
  type ConversationDrafts,
} from "../apps/studio/src/conversation-drafts.ts";
import type { OutlineContext } from "../packages/contracts/src/product-outline.ts";

const projectId = "3b2d3cba-7bc7-4e39-ae9c-bef65db5f2aa";
const scope: OutlineContext = {
  schema: 1,
  projectId,
  revision: 3,
  featureId: "notes-search",
  action: "check",
};

test("unsent feature discussions restore their exact scope without creating a conversation", () => {
  const initial: ConversationDrafts = {
    "draft:notes": {
      text: "先检查关键词搜索",
      projectId,
      attachments: ["/notes/example.json"],
      outlineContext: scope,
    },
  };
  const restored = initializeDrafts(JSON.parse(JSON.stringify(initial)), {
    projectId,
    currentKey: "draft:notes",
  });
  assert.deepEqual(restored.drafts, initial);
  const selected = findOrCreateDraft(restored.drafts, projectId, "draft:notes");
  assert.equal(selected.draftKey, "draft:notes");
  assert.equal(
    Object.keys(selected.drafts).some((key) => key.startsWith("conversation:")),
    false,
  );
});

test("moving a draft drops the previous project's feature scope and keeps the user's draft", () => {
  const initial: ConversationDrafts = {
    "draft:notes": {
      text: "我还没写完",
      projectId,
      attachments: ["/notes/example.json"],
      outlineContext: scope,
    },
  };
  const result = assignDraftProject(
    initial,
    "draft:notes",
    "cccaab61-58c5-41b4-8e02-98d061ce9265",
  );
  assert.equal(result["draft:notes"].outlineContext, undefined);
  assert.equal(result["draft:notes"].text, "我还没写完");
  assert.deepEqual(result["draft:notes"].attachments, ["/notes/example.json"]);
  assert.deepEqual(initial["draft:notes"].outlineContext, scope);
});

test("acknowledgement consumes the sent feature scope and preserves later input", () => {
  const initial: ConversationDrafts = {
    "draft:notes": {
      text: "发送后补充的想法",
      projectId,
      outlineContext: scope,
    },
  };
  const result = acknowledgeDraft(
    initial,
    "draft:notes",
    "conversation:notes",
    "原先发出的内容",
    [],
    scope,
  );
  assert.equal(result["conversation:notes"].text, "发送后补充的想法");
  assert.equal(result["conversation:notes"].outlineContext, undefined);
  assert.equal(result["draft:notes"].outlineContext, undefined);
});

test("a newly selected feature scope survives an earlier message acknowledgement", () => {
  const nextScope: OutlineContext = {
    ...scope,
    featureId: "export-json",
    action: "explain",
  };
  const initial: ConversationDrafts = {
    "conversation:notes": { text: "解释导出范围", outlineContext: nextScope },
  };
  const result = acknowledgeDraft(
    initial,
    "conversation:notes",
    "conversation:notes",
    "检查搜索",
    [],
    scope,
  );
  assert.deepEqual(result["conversation:notes"].outlineContext, nextScope);
  assert.equal(result["conversation:notes"].text, "解释导出范围");
});

test("malformed persisted feature references cannot become a scoped CLI instruction", () => {
  const result = initializeDrafts(
    {
      "draft:notes": {
        text: "保留输入",
        projectId,
        outlineContext: { ...scope, revision: -1 },
      },
    },
    { projectId, currentKey: "draft:notes" },
  );
  assert.equal(result.drafts["draft:notes"].outlineContext, undefined);
  assert.equal(result.drafts["draft:notes"].text, "保留输入");
});
