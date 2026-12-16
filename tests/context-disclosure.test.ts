import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  ContextDisclosure,
  ContextDecision,
} from "../apps/studio/src/ContextDisclosure.tsx";
import type {
  ProjectContextRecord,
  ProjectContextDecision,
} from "../packages/contracts/src/contracts.ts";

const record: ProjectContextRecord = {
  id: "network-choice",
  version: 2,
  revision: 3,
  projectId: "project",
  conversationId: null,
  kind: "decision",
  state: "active",
  scope: "project",
  topic: "更新检查",
  body: "允许检查新版本，更新包仍由用户手动下载。",
  source: {
    runId: "source-run",
    type: "input",
    id: "user-choice",
    quote: "允许检查新版本，下载前问我。",
  },
  supersedes: { id: "network-choice", version: 1 },
  createdAt: "2026-11-03T00:00:00Z",
};
const render = (
  records: ProjectContextRecord[],
  previous: ProjectContextRecord[] = [],
  notice?: string,
) =>
  renderToStaticMarkup(
    createElement(ContextDisclosure, {
      records,
      previous,
      notice,
      onSource() {},
    }),
  );

test("only a confirmed active decision from user input links to its decision", () => {
  assert.match(render([record]), /查看决定/);
  for (const change of [
    { ...record, source: { ...record.source, type: "item" as const } },
    { ...record, state: "retired" as const },
    { ...record, kind: "proposal" as const, state: "tentative" as const },
    { ...record, kind: "finding" as const },
  ]) {
    assert.match(render([change]), /查看出处/);
    assert.doesNotMatch(render([change]), /查看决定/);
  }
});

test("a concrete cross-conversation change retains readable before and after without inventing execution", () => {
  const before = { ...record, version: 1, body: "首版保持离线，不主动联网。" };
  const note = "约定确认不代表相关改动已完成，执行情况见对应工作记录。";
  const markup = render([record], [before], note);
  assert.match(markup, /之前 · 已确认/);
  assert.match(markup, /首版保持离线，不主动联网。/);
  assert.match(markup, /现在 · 已确认/);
  assert.match(markup, /允许检查新版本，更新包仍由用户手动下载。/);
  assert.equal(markup.split(note).length - 1, 1);
  assert.doesNotMatch(markup, /尚未修改代码|已经完成修改|代码已实施/);
  const unchanged = render([record], [{ ...record }]);
  assert.doesNotMatch(unchanged, /之前 ·|现在 ·/);
});

test("resolved project choices say the convention was confirmed without claiming implementation", () => {
  const decision: ProjectContextDecision = {
    id: "decision",
    projectId: "project",
    conversationId: "conversation",
    runId: "source-run",
    messageId: "reply",
    basisProjectRevision: 2,
    basisRunRevision: 1,
    title: "如何检查更新？",
    status: "resolved",
    selectedOptionId: "manual-download",
    sourceInputId: "user-choice",
    options: [
      {
        id: "manual-download",
        label: "允许检查，手动下载",
        description: "可以检查版本，下载前确认。",
        updates: [],
      },
    ],
    createdAt: "2026-11-03T00:00:00Z",
    updatedAt: "2026-11-03T00:00:01Z",
  };
  const markup = renderToStaticMarkup(
    createElement(ContextDecision, {
      decision,
      revision: 3,
      busy: false,
      onResolve() {},
      onDefer() {},
      onDiscuss() {},
    }),
  );
  assert.match(markup, /约定已确认：允许检查，手动下载/);
  assert.doesNotMatch(
    markup,
    /已采用|已实施|已完成|尚未修改|type="radio"|按此处理/,
  );
});

test("memory disclosures distinguish conditional experience, historical versions and a stopped rule without suggesting the change was implemented", () => {
  const experience: ProjectContextRecord = {
    ...record,
    kind: "experience",
    applicability: "仅限小型 CSV 文件。",
  };
  assert.match(render([experience]), /经验参考/);
  assert.match(render([experience]), /适用条件：/);
  const retired: ProjectContextRecord = {
    ...record,
    version: 3,
    state: "retired",
    retirement: { reason: "旧格式不再适用。", cause: "user" },
  };
  const markup = renderToStaticMarkup(
    createElement(ContextDisclosure, {
      records: [record],
      currentRecords: [retired],
      onSource() {},
    }),
  );
  assert.match(markup, /已停用/);
  assert.match(markup, /旧格式不再适用/);
  assert.match(markup, /查看出处/);
  assert.doesNotMatch(markup, /查看决定|已实施|已完成/);
  const updated = renderToStaticMarkup(
    createElement(ContextDisclosure, {
      records: [record],
      currentRecords: [{ ...record, version: 3 }],
      onSource() {},
    }),
  );
  assert.match(updated, /历史版本/);
  assert.match(
    render([
      {
        ...retired,
        retirement: { reason: "前提已变化。", cause: "dependency" },
      },
    ]),
    /待复核/,
  );
});

test("deleted conversations show an in-place quote and no navigation to the removed source", () => {
  const markup = renderToStaticMarkup(
    createElement(ContextDisclosure, {
      records: [record],
      deletedSourceRunIds: [record.source.runId],
      onSource() {},
    }),
  );
  assert.match(markup, /来源对话已删除/);
  assert.match(markup, /aria-expanded="true"[^>]*>/);
  assert.match(markup, /<blockquote[^>]*>允许检查新版本，下载前问我。/);
  assert.doesNotMatch(markup, /查看出处|查看决定|<blockquote[^>]*hidden/);
  assert.match(render([record]), /aria-expanded="false"/);
});
