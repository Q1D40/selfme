import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  ExperienceState,
  DesktopAPI,
  ExperienceFinding,
  ExperienceCheckpoint,
  RunView,
  WorkItem,
  Project,
} from "../packages/contracts/src/contracts.ts";
import { LanguageProvider } from "../apps/studio/src/localization.tsx";
import { createAppPreferencesClient } from "../packages/contracts/src/app-preferences-client.ts";
import type { ProjectOutlineView } from "../packages/contracts/src/product-outline.ts";
import {
  findingFeatures,
  improvementFindings,
} from "../apps/studio/src/product-improvement-bindings.ts";
import {
  experienceBindings,
  experiencePreviewAction,
  experienceSummary,
  experienceContinueLabel,
  experienceRecommendedFindings,
  experienceFailedFindings,
  type ExperienceBinding,
} from "../apps/studio/src/experience-bindings.ts";
import {
  ExperienceEntry,
  ExperienceView,
} from "../apps/studio/src/ExperienceView.tsx";
import {
  canonicalDeliveries,
  isExperienceTarget,
  deliveryServiceOwners,
  type DeliveryArtifact,
} from "../apps/studio/src/delivery-bindings.ts";
import { ArtifactDelivery } from "../apps/studio/src/ArtifactDelivery.tsx";
import { ConversationActivity } from "../apps/studio/src/ConversationActivity.tsx";
import { experienceProgressRows } from "../apps/studio/src/experience-progress.ts";
import { ExperienceProgress } from "../apps/studio/src/ExperienceProgress.tsx";
import {
  ExperienceSelectionDrafts,
  experienceSelectionDrafts,
  type ExperienceSelectionIdentity,
} from "../apps/studio/src/experience-selection.ts";

const at = "2026-11-03T10:00:00.000Z";
const verifyEvidence = (turnId = "verify-turn") => ({
  runId: "experience",
  itemId: "verified-export",
  turnId,
  label: "查看导出测试",
  quote: "expected 3 entries, received 1",
  kind: "test" as const,
});
const issue = (
  id: string,
  extra: Partial<ExperienceFinding> = {},
): ExperienceFinding => ({
  id,
  key: id,
  fingerprint: id,
  artifactIdentity: "preview:file:///project/index.html",
  kind: "reproduced",
  title: "搜索清空后没有恢复全部条目",
  description: "清空筛选仍只剩一个条目。",
  status: "open",
  steps: ["输入课程", "清空搜索"],
  expected: "恢复全部条目",
  actual: "仍只有一个条目",
  evidence: [
    {
      runId: "native",
      itemId: "browser-action",
      turnId: "discover-turn",
      label: "查看浏览器操作",
      quote: "清空后条目仍为 1",
      kind: "interaction",
    },
  ],
  firstSeenAt: at,
  updatedAt: at,
  originRunIds: ["experience"],
  ...extra,
});
const state = (extra: Partial<ExperienceState> = {}): ExperienceState => ({
  schema: 1,
  id: "experience",
  targetRunId: "delivery",
  artifactId: "app",
  artifactIdentity: "preview:file:///project/index.html",
  title: "Notebook",
  mode: "confirm",
  status: "review",
  phase: "discover",
  revision: 2,
  token: "private-token",
  scope: "核对已有搜索与导出，不新增功能。",
  summary: "已实际复现一个搜索问题；另有一个待确认建议。",
  findings: [
    issue("search"),
    issue("tags", {
      kind: "inferred",
      status: "candidate",
      title: "增加标签筛选",
      evidence: [
        {
          runId: "native",
          itemId: "inspection",
          turnId: "discover-turn",
          label: "查看代码检查",
          quote: "已有标签数据，但尚无筛选入口。",
          kind: "inspection",
        },
      ],
    }),
  ],
  checks: [],
  changes: [],
  selectedFindingIds: [],
  startedAt: at,
  updatedAt: at,
  turnId: "discover-turn",
  messageId: "findings-message",
  history: [],
  ...extra,
});
const message = (id: string, turnId: string, createdAt = at): WorkItem => ({
  id,
  runId: "experience",
  turnId,
  type: "agentMessage",
  status: "completed",
  text: id,
  command: null,
  cwd: null,
  exitCode: null,
  details: "",
  createdAt,
  totalLength: id.length,
  truncated: false,
});
const progressItem = (
  id: string,
  command: string,
  status = "completed",
  extra: Partial<WorkItem> = {},
): WorkItem => ({
  ...message(id, "discover-turn"),
  type: "commandExecution",
  command,
  text: "actual tool output",
  status,
  exitCode: status === "completed" ? 0 : null,
  ...extra,
});

test("inspection progress uses native actions, known browser verbs and truthful operation states, never plans or management calls", () => {
  const s = state({ status: "running" }),
    b = binding(s),
    r = owner(s, { status: "running" });
  const items = [
    message("public-comment", "discover-turn"),
    progressItem("tests", "/bin/zsh -lc 'npm test'"),
    progressItem(
      "browser",
      "/bin/zsh -lc \"node /cache/playwright-cli.js --session=qa run-code 'async (page) => {}'\"",
      "inProgress",
    ),
    progressItem("foreign", "npm test", "completed", { runId: "other" }),
    progressItem("old", "npm test", "completed", { turnId: "old-turn" }),
    progressItem("plan", "echo plan", "completed", { type: "plan" }),
    progressItem("management", "", "completed", {
      type: "dynamicToolCall",
      details: JSON.stringify({ tool: "selfme_experience_state" }),
    }),
  ];
  const rows = experienceProgressRows(b, r, items);
  assert.deepEqual(
    rows.map((x) => [x.id, x.label, x.status, x.statusLabel]),
    [
      ["tests", "运行项目测试", "completed", "已执行"],
      ["browser", "检查网页交互", "running", "进行中"],
    ],
  );
  const html = renderToStaticMarkup(
    createElement(ExperienceProgress, {
      binding: b,
      owner: r,
      items,
      readOnly: false,
      onSource: () => {},
    }),
  );
  assert.match(html, /experience-progress/);
  assert.match(html, /open=""/);
  assert.match(html, /aria-current="step"/);
  assert.match(html, /检查网页交互/);
  assert.doesNotMatch(html, /已通过|async \(page\)|echo plan/);
  const future = progressItem("future", "", "completed", {
    type: "futureActivity",
    details: JSON.stringify({ summary: "收到一项新的活动记录" }),
  });
  const recorded = experienceProgressRows(b, r, [future]);
  assert.equal(recorded[0].label, "收到一项新的活动记录");
  assert.equal(recorded[0].statusLabel, "已记录");
});

test("paused and historical inspection rows do not spin or turn later completion into historical success", () => {
  const s = state({ status: "paused" }),
    b = binding(s),
    r = owner(s, { status: "paused" });
  const item = progressItem("unfinished", "npm test", "inProgress");
  const html = renderToStaticMarkup(
    createElement(ExperienceProgress, {
      binding: b,
      owner: r,
      items: [item],
      readOnly: false,
      onSource: () => {},
    }),
  );
  assert.match(html, /已暂停/);
  assert.doesNotMatch(html, /ui-spinner|aria-current="step"/);
  const historical: ExperienceBinding = {
    ...b,
    current: false,
    state: {
      id: "checkpoint",
      phase: "discover",
      status: "paused",
      revision: 2,
      turnId: "discover-turn",
      messageId: null,
      summary: "",
      findings: [],
      checks: [],
      changes: [],
      at: "2026-11-03T10:00:01.000Z",
    },
  };
  const later = progressItem("unfinished", "npm test", "completed", {
    details: JSON.stringify({
      startedAtMs: Date.parse(at),
      completedAtMs: Date.parse("2026-11-03T10:00:02.000Z"),
      durationMs: 2000,
    }),
  });
  const rows = experienceProgressRows(historical, r, [later]);
  assert.equal(rows[0].status, "paused");
  assert.equal(rows[0].detail, "");
});

test("inspection progress preserves verified reports but cannot promote an old phase's passed checks during new work", () => {
  const check = {
    id: "old-test",
    label: "搜索测试",
    status: "passed" as const,
    detail: "checked",
    evidence: [verifyEvidence("old-turn")],
  };
  const current = state({ status: "running", checks: [check] }),
    r = owner(current, { status: "running" });
  assert.deepEqual(experienceProgressRows(binding(current), r, []), []);
  assert.deepEqual(
    experienceProgressRows(
      binding(current),
      { ...r, status: "awaiting_input" },
      [],
    ),
    [],
  );
  const done = state({ status: "completed", checks: [check] });
  assert.equal(
    experienceProgressRows(binding(done), owner(done), [])[0].statusLabel,
    "已通过",
  );
  const failed = progressItem("failed-tool", "npm test", "completed", {
    exitCode: 1,
  });
  assert.equal(
    experienceProgressRows(binding(current), r, [failed])[0].statusLabel,
    "操作失败",
  );
});

test("long inspection streams show recent actions, retain earlier records and do not present a partial history as a complete count", () => {
  const s = state({ status: "running" }),
    r = owner(s, { status: "running", itemCount: 500 });
  const items = Array.from({ length: 12 }, (_, i) =>
    progressItem(`observed-${i}`, "npm test"),
  );
  const html = renderToStaticMarkup(
    createElement(ExperienceProgress, {
      binding: binding(s),
      owner: r,
      items,
      readOnly: false,
      onSource: () => {},
    }),
  );
  assert.equal((html.match(/data-progress-item=/g) || []).length, 5);
  assert.match(html, /更早的 7 项记录/);
  assert.match(html, /最近记录/);
  assert.doesNotMatch(html, /已记录 12 项|百分比/);
  const parallel = [
    progressItem("long-running", "npm test", "inProgress"),
    ...items,
  ];
  const activeHTML = renderToStaticMarkup(
    createElement(ExperienceProgress, {
      binding: binding(s),
      owner: r,
      items: parallel,
      readOnly: false,
      onSource: () => {},
    }),
  );
  assert.match(activeHTML, /data-progress-item="long-running"/);
  assert.equal((activeHTML.match(/data-progress-item=/g) || []).length, 6);
});
function owner(
  experience: ExperienceState,
  extra: Partial<RunView> = {},
): RunView {
  return {
    id: "experience",
    projectId: "p",
    createdAt: at,
    status: "awaiting_input",
    itemCount: 1,
    experience,
    items: [],
    ...extra,
  } as RunView;
}
let bindingSerial = 0;
function binding(experience = state(), current = true): ExperienceBinding {
  return {
    conversationId: `conversation-${++bindingSerial}`,
    runId: "experience",
    key: "experience:phase-message",
    messageId: experience.messageId,
    current,
    state: experience,
    mode: experience.mode,
    scope: experience.scope,
    title: experience.title,
  };
}
function renderView(
  value: ExperienceBinding,
  { readOnly = false, running = false } = {},
) {
  return renderToStaticMarkup(
    createElement(ExperienceView, {
      binding: value,
      busy: false,
      readOnly,
      running,
      onChoose: async () => {},
      onContinue: async () => {},
      onStop: async () => {},
      onSource: () => {},
    }),
  );
}

test("adopted inquiry remains in its collapsed evidence, not as another pending question", () => {
  const inquiry: NonNullable<ExperienceState["inquiry"]> = {
    question: "是否采纳本机课程管理初版？",
    trigger: "manual",
    sourceVersion: "source-v1",
    sources: [
      { kind: "project", label: "用户要求", detail: "本机使用，不增加账号。" },
    ],
    capabilities: [],
  };
  const review = renderView(binding(state({ inquiry })));
  assert.ok(review.indexOf("本轮调查：") < review.indexOf("<details"));
  for (const result of [
    state({ inquiry, phase: "verify", status: "completed" }),
    state({ inquiry, status: "deferred" }),
  ]) {
    const html = renderView(binding(result));
    assert.doesNotMatch(html, /本轮调查：/);
    const methods = html.match(/<details[^>]*discovery-methods[^>]*>/)?.[0];
    assert.ok(methods);
    assert.doesNotMatch(methods, /\sopen(?:=|\s|>)/);
    assert.ok(html.indexOf("调查问题：") > html.indexOf("依据与采用的方法"));
  }
});

test("review presents real reproduction separately from inferred suggestions, without internal authorization data", () => {
  const html = renderView(binding());
  assert.match(html, /处理所选 1 项并复验/);
  assert.match(html, /改进建议/);
  assert.match(html, /输入课程/);
  assert.match(html, /清空后条目仍为 1/);
  assert.match(html, /查看浏览器操作/);
  assert.doesNotMatch(html, /private-token|basisRevision|scopeVersion/);
  assert.equal((html.match(/type="checkbox"/g) ?? []).length, 1);
  assert.match(html, /experience-finding-select[^>]*checked=""/);
  assert.match(html, /需另行确认/);
});

test("related functions share the real finding ledger, old replies borrow navigation only, and new capabilities remain project findings", () => {
  const historical = issue("search"),
    linked = {
      ...historical,
      featureIds: ["search", "export"],
      observedSourceVersion: "v1",
    };
  const project = {
    id: "p",
    name: "Notebook",
    path: "/project",
    createdAt: at,
    experience: {
      schema: 1,
      revision: 1,
      findings: [
        linked,
        issue("tags", { kind: "inferred", status: "candidate" }),
      ],
    },
  } satisfies Project;
  const outline = {
    schema: 1,
    projectId: "p",
    revision: 1,
    status: "ready",
    currentVersion: "v2",
    snapshot: {
      sourceVersion: "v2",
      checkedAt: 0,
      summary: "已有功能",
      groups: [
        {
          id: "notes",
          title: "笔记",
          features: ["search", "export"].map((id) => ({
            id,
            title: id,
            summary: id,
            behavior: [],
            limits: [],
            evidence: [],
            checks: [],
            relatedIds: [],
          })),
        },
      ],
      coverage: { partial: false, files: 1, omitted: 0 },
    },
    changes: [],
    error: "",
    updatedAt: at,
  } satisfies ProjectOutlineView;
  assert.deepEqual(
    findingFeatures(historical, project, outline).map((feature) => feature.id),
    ["search", "export"],
  );
  assert.equal(
    historical.featureIds,
    undefined,
    "Old reply facts are never rewritten by navigation projection.",
  );
  const projected = improvementFindings(project, outline);
  assert.equal(projected[0]!.historical, true);
  assert.deepEqual(projected[1]!.features, []);
  const html = renderToStaticMarkup(
    createElement(ExperienceView, {
      binding: binding(
        state({ findings: [historical, project.experience.findings[1]!] }),
      ),
      project,
      outline,
      busy: false,
      readOnly: false,
      running: false,
      onChoose: async () => {},
      onContinue: async () => {},
      onStop: async () => {},
      onSource: () => {},
      onFeature: () => {},
      onDiscussFinding: () => {},
    }),
  );
  assert.match(html, /相关功能/);
  assert.match(html, /data-experience-feature="search"/);
  assert.match(html, /data-experience-feature="export"/);
  assert.match(html, /讨论建议/);
  assert.equal((html.match(/data-experience-feature=/g) ?? []).length, 2);
  assert.match(html, /data-reading-anchor/);
});

test("recommended repair count excludes inherited findings not reproduced in this experience", () => {
  const value = state({
    findings: [
      issue("current"),
      issue("old", { originRunIds: ["older-experience"] }),
    ],
  });
  const html = renderView(binding(value));
  assert.match(html, /处理所选 1 项并复验/);
  assert.doesNotMatch(html, /处理所选 2 项并复验/);
});

test("historical and archived experience replies preserve evidence while offering no write actions or running animation", () => {
  for (const [value, options] of [
    [binding(state(), false), {}],
    [binding(), { readOnly: true }],
  ] as const) {
    const html = renderView(value, options);
    assert.match(html, /查看复现依据/);
    assert.match(html, /查看建议依据/);
    assert.doesNotMatch(
      html,
      /处理所选 1 项并复验|稍后处理|继续修复|ui-spinner/,
    );
    assert.doesNotMatch(html, /type="checkbox"/);
  }
});

const selectionIdentity = (
  extra: Partial<ExperienceSelectionIdentity> = {},
): ExperienceSelectionIdentity => ({
  conversationId: "selection-conversation",
  runId: "selection-run",
  messageId: "selection-message",
  revision: 4,
  ...extra,
});

test("review selection drafts preserve a precise subset across remounts without mutating the finding ledger", async () => {
  const drafts = new ExperienceSelectionDrafts(),
    identity = selectionIdentity(),
    findings = [
      issue("search"),
      issue("export"),
      issue("tags", { kind: "inferred", status: "candidate" }),
    ];
  const before = JSON.stringify(findings),
    available = experienceRecommendedFindings(
      state({ findings }),
      "experience",
    ).map((finding) => finding.id);
  assert.deepEqual(drafts.snapshot(identity, available).selectedIds, [
    "search",
    "export",
  ]);
  drafts.toggle(identity, available, "search", false);
  drafts.toggle(identity, available, "tags", true);
  assert.deepEqual(
    drafts.snapshot({ ...identity }, [...available]).selectedIds,
    ["export"],
  );
  const accepted: unknown[] = [];
  assert.equal(
    await drafts.submit(
      identity,
      available,
      "recommended",
      async (choice, ids) => {
        accepted.push([choice, ids]);
      },
    ),
    true,
  );
  assert.deepEqual(accepted, [["recommended", ["export"]]]);
  assert.equal(JSON.stringify(findings), before);
  assert.equal(
    await drafts.submit({ ...identity }, available, "recommended", async () => {
      throw new Error("must not submit twice");
    }),
    false,
  );
});

test("review drafts distinguish conversation, work, message and revision while returning to the same version keeps choices", () => {
  const drafts = new ExperienceSelectionDrafts(),
    identity = selectionIdentity(),
    available = ["search", "export"];
  drafts.toggle(identity, available, "search", false);
  for (const extra of [
    { conversationId: "another-c" },
    { runId: "another-r" },
    { messageId: "another-m" },
    { revision: 5 },
  ])
    assert.deepEqual(
      drafts.snapshot(selectionIdentity(extra), available).selectedIds,
      available,
    );
  assert.deepEqual(drafts.snapshot(identity, available).selectedIds, [
    "export",
  ]);
  assert.deepEqual(drafts.snapshot(identity, ["search"]).selectedIds, []);
});

test("loading the recorded review message does not reset same-version standalone choices", () => {
  const value = binding(),
    standalone = { ...value, messageId: null };
  renderView(standalone);
  experienceSelectionDrafts.toggle(
    {
      conversationId: value.conversationId,
      runId: value.runId,
      messageId: value.state.messageId!,
      revision: value.state.revision,
    },
    ["search"],
    "search",
    false,
  );
  assert.match(renderView(standalone), /选择要处理的问题/);
  assert.match(renderView(value), /选择要处理的问题/);
});

test("empty review selection cannot authorize work but can be deferred", async () => {
  const drafts = new ExperienceSelectionDrafts(),
    identity = selectionIdentity(),
    available = ["search"];
  drafts.toggle(identity, available, "search", false);
  let called = 0;
  assert.equal(
    await drafts.submit(identity, available, "recommended", async () => {
      called++;
    }),
    false,
  );
  assert.equal(called, 0);
  assert.equal(
    await drafts.submit(identity, available, "later", async (choice, ids) => {
      called++;
      assert.equal(choice, "later");
      assert.deepEqual(ids, []);
    }),
    true,
  );
  assert.equal(called, 1);
  const html = renderView(binding(state({ observedFindingIds: [] })));
  assert.match(html, /选择要处理的问题/);
  assert.match(html, /ui-button--primary[^>]*disabled=""/);
});

test("in-flight review blocks both actions across rerenders, then a rejected command restores the same subset for retry", async () => {
  const drafts = new ExperienceSelectionDrafts(),
    identity = selectionIdentity(),
    available = ["search", "export"];
  drafts.toggle(identity, available, "search", false);
  let fail!: (cause: Error) => void,
    calls = 0,
    notifications = 0;
  const unsubscribe = drafts.subscribe(identity, available, () => {
    notifications++;
  });
  const first = drafts.submit(
    identity,
    available,
    "recommended",
    async (_choice, ids) => {
      calls++;
      assert.deepEqual(ids, ["export"]);
      await new Promise<void>((_resolve, reject) => {
        fail = reject;
      });
    },
  );
  assert.equal(drafts.snapshot({ ...identity }, available).pending, true);
  drafts.toggle(identity, available, "search", true);
  assert.equal(
    await drafts.submit(identity, available, "later", async () => {
      calls++;
    }),
    false,
  );
  fail(new Error("版本已变化，请重试。"));
  assert.equal(await first, false);
  const retry = drafts.snapshot(identity, available);
  assert.equal(retry.pending, false);
  assert.equal(retry.submitted, false);
  assert.match(retry.error, /版本已变化/);
  assert.deepEqual(retry.selectedIds, ["export"]);
  assert.equal(
    await drafts.submit(
      identity,
      available,
      "recommended",
      async (_choice, ids) => {
        calls++;
        assert.deepEqual(ids, ["export"]);
      },
    ),
    true,
  );
  assert.equal(calls, 2);
  assert.ok(notifications >= 4);
  unsubscribe();
});

test("failed subset verification excludes unselected open issues and unrelated failed history", () => {
  const selected = issue("export", {
    title: "所选导出仍失败",
    verification: {
      id: "export-check",
      findingId: "export",
      label: "导出",
      status: "failed",
      detail: "导出仍不完整",
      evidence: [verifyEvidence()],
    },
  });
  const unselected = issue("search", { title: "未选搜索仍待处理" });
  const oldFailed = issue("old", {
    title: "此前另一问题",
    verification: {
      id: "old-check",
      findingId: "old",
      label: "旧检查",
      status: "failed",
      detail: "原失败",
      evidence: [],
    },
  });
  const value = state({
    status: "failed",
    phase: "verify",
    turnId: "verify-turn",
    selectedFindingIds: [selected.id],
    findings: [selected, unselected, oldFailed],
    checks: [selected.verification!],
  });
  const html = renderView(binding(value));
  assert.match(html, /所选导出仍失败|继续修复并复验/);
  assert.doesNotMatch(html, /未选搜索仍待处理|此前另一问题/);
  assert.deepEqual(
    experienceFailedFindings(value).map((finding) => finding.id),
    ["export"],
  );
  const checkpoint: ExperienceCheckpoint = {
    id: "failed-receipt",
    phase: "verify",
    status: "failed",
    revision: 4,
    turnId: "verify-turn",
    messageId: "verify-message",
    summary: "导出未通过",
    findings: value.findings,
    checks: value.checks,
    changes: [],
    at,
  };
  assert.deepEqual(
    experienceFailedFindings(checkpoint).map((finding) => finding.id),
    ["export"],
  );
  assert.equal(value.findings.length, 3);
});

test("running verification shows actual checks without repeating every discovered issue", () => {
  const value = state({
    phase: "verify",
    status: "running",
    checks: [
      {
        id: "clear",
        label: "清空搜索",
        status: "unavailable",
        detail: "任务浏览器已关闭，未取得复验结果。",
        evidence: [],
      },
    ],
  });
  const html = renderView(binding(value), { running: true });
  assert.match(html, /正在复验改进结果/);
  assert.match(html, /未验证/);
  assert.match(html, /任务浏览器已关闭/);
  assert.doesNotMatch(html, /experience-finding-heading|已通过/);
});

test("failed verification keeps unresolved issue and retry, while completion includes retained suggestions", () => {
  const resolved = issue("clear", { status: "resolved" });
  const failed = issue("export", {
    title: "导出仍不完整",
    verification: {
      id: "export",
      findingId: "export",
      label: "导出备份",
      status: "failed",
      detail: "筛选后导出仍只有一条。",
      evidence: [verifyEvidence()],
    },
  });
  const value = state({
    status: "failed",
    phase: "verify",
    findings: [resolved, failed],
    selectedFindingIds: [failed.id],
    turnId: "verify-turn",
    checks: [failed.verification!],
    failure: "导出复验未通过。",
  });
  const html = renderView(binding(value));
  assert.match(html, /导出仍不完整|复验未通过|继续修复并复验/);
  assert.doesNotMatch(html, /搜索清空后没有恢复全部条目/);
  const complete = renderView(
    binding(
      state({
        status: "completed",
        phase: "verify",
        findings: [
          resolved,
          issue("tags", { kind: "inferred", status: "candidate" }),
        ],
      }),
    ),
  );
  assert.match(complete, /复验通过/);
  assert.match(complete, /改进建议/);
  assert.doesNotMatch(complete, /继续修复并复验|处理所选 1 项并复验/);
});

test("phase receipts attach to their actual messages, remain immutable and do not substitute a missing source", () => {
  const original = state();
  const checkpoint: ExperienceCheckpoint = {
    id: "discovered",
    phase: "discover",
    status: "review",
    revision: 2,
    turnId: original.turnId,
    messageId: original.messageId,
    summary: original.summary,
    findings: structuredClone(original.findings),
    checks: [],
    changes: [],
    at,
  };
  const current = state({
    revision: 4,
    phase: "verify",
    status: "running",
    messageId: "verify-message",
    turnId: "verify-turn",
    history: [checkpoint],
  });
  const before = JSON.stringify(current);
  const items = [
    message("findings-message", "discover-turn"),
    message("verify-message", "verify-turn"),
  ];
  const projected = experienceBindings(owner(current), items);
  assert.equal(projected.length, 2);
  assert.equal(projected[0].messageId, "findings-message");
  assert.equal(projected[0].current, false);
  assert.equal(projected[1].messageId, "verify-message");
  assert.equal(projected[1].current, true);
  assert.equal(
    experienceBindings(owner(current), [
      message("earlier-in-turn", "verify-turn"),
    ]).at(-1)?.messageId,
    null,
  );
  assert.equal(JSON.stringify(current), before);
});

const legacyExperienceSummary =
  "先实际体验现有成果，再整理有依据的问题与改进建议。";

test("legacy paused startup checkpoints do not append repeated placeholder text or empty blocks", () => {
  const paused = state({
    status: "paused",
    summary: legacyExperienceSummary,
    messageId: null,
    turnId: "empty-turn",
    revision: 1,
  });
  const checkpoint = (id: string): ExperienceCheckpoint => ({
    id,
    phase: "discover",
    status: "paused",
    revision: 1,
    turnId: id,
    messageId: null,
    summary: legacyExperienceSummary,
    findings: structuredClone(paused.findings),
    checks: [],
    changes: [],
    at,
  });
  const current = state({
    status: "review",
    revision: 4,
    history: [checkpoint("old-pause-a"), checkpoint("old-pause-b")],
  });
  const before = JSON.stringify(current);
  const bindings = experienceBindings(owner(current), [
    message("findings-message", "discover-turn"),
  ]);
  assert.equal(bindings.length, 3, "durable historical bindings remain intact");
  const html = bindings.map((b) => renderView(b, { readOnly: true })).join("");
  assert.doesNotMatch(html, /先实际体验现有成果/);
  assert.equal((html.match(/class="product-experience"/g) || []).length, 1);
  assert.match(html, /搜索清空后没有恢复全部条目/);
  assert.equal(
    JSON.stringify(current),
    before,
    "presentation never rewrites historical data",
  );
});

test("paused work retains its continue action and actual historical inspection stays available without startup filler", () => {
  const paused = state({
    status: "paused",
    summary: legacyExperienceSummary,
    messageId: null,
  });
  const current = renderView(binding(paused));
  assert.match(current, /继续/);
  assert.doesNotMatch(current, /先实际体验现有成果/);
  const b = binding(paused, false);
  const html = renderToStaticMarkup(
    createElement(ExperienceView, {
      binding: b,
      owner: owner(paused, { status: "paused" }),
      items: [progressItem("actual-test", "node --test")],
      busy: false,
      readOnly: true,
      running: false,
      onChoose: async () => {},
      onContinue: async () => {},
      onStop: async () => {},
      onSource: () => {},
    }),
  );
  assert.match(html, /查看体验与检查记录/);
  assert.doesNotMatch(html, /先实际体验现有成果/);
});

test("an unavailable original reply does not hide a real report and identical factual reports are not globally deduplicated", () => {
  const report = "实际复现了备份导入跳过排课冲突检查，未修改项目。";
  const historical = state({
    status: "paused",
    messageId: null,
    summary: report,
  });
  const html = [
    renderView(binding(historical, false)),
    renderView(binding(historical, false)),
  ].join("");
  assert.equal(html.split(report).length - 1, 2);
  assert.equal(
    experienceSummary(report, report),
    "",
    "a report repeated by its own public reply remains hidden",
  );
});

test("fresh confirmation after a scope change preserves the historical automatic mode", () => {
  const original = state({ mode: "automatic" });
  const checkpoint: ExperienceCheckpoint = {
    id: "before-scope-change",
    phase: "discover",
    status: "review",
    revision: original.revision,
    turnId: original.turnId,
    messageId: original.messageId,
    summary: original.summary,
    findings: structuredClone(original.findings),
    checks: [],
    changes: [],
    at,
    mode: "automatic",
  };
  const updated = state({
    mode: "confirm",
    revision: 4,
    messageId: "rechecked-message",
    turnId: "rechecked-turn",
    history: [checkpoint],
  });
  const bindings = experienceBindings(owner(updated), [
    message("findings-message", "discover-turn"),
    message("rechecked-message", "rechecked-turn"),
  ]);
  assert.equal(bindings[0].mode, "automatic");
  assert.equal(bindings[1].mode, "confirm");
});

test("artifact experience entry is disabled during active work and absent from read-only history", () => {
  const render = (readOnly: boolean, disabled: boolean) =>
    renderToStaticMarkup(
      createElement(ExperienceEntry, {
        readOnly,
        disabled,
        onStart: async () => {},
      }),
    );
  assert.equal(render(true, false), "");
  assert.match(render(false, true), /体验并检查/);
  assert.match(render(false, true), /disabled=""/);
  assert.match(render(false, false), /aria-label="体验方式"/);
  assert.doesNotMatch(render(false, false), /aria-expanded="true"/);
});

const artifact = (
  id: string,
  resourceKey: string,
  extra: Partial<DeliveryArtifact> = {},
): DeliveryArtifact => ({
  id,
  runId: "delivery",
  kind: "preview",
  title: "App",
  path: "/project/index.html",
  url: null,
  createdAt: at,
  resourceKey,
  ...extra,
});
const server = {
  id: "real-root-service",
  runId: "delivery",
  artifactId: "app",
  title: "Preview",
  url: "http://127.0.0.1:3000",
  state: "running" as const,
  managed: true as const,
};

test("canonical aliases collapse without hiding equally named but independent artifacts", () => {
  const first = artifact("app", "html-a", { previewService: server });
  const alias = artifact("url-alias", "html-a", {
    kind: "web",
    path: null,
    url: "http://127.0.0.1:3000",
  });
  const second = artifact("different-html", "html-b");
  const unknown = artifact("unresolved", "", { url: null });
  const projected = canonicalDeliveries([alias, first, second, unknown]);
  assert.equal(projected.length, 3);
  assert.equal(projected[0].kind, "preview");
  assert.equal(projected[0].previewService?.id, server.id);
  assert.equal(canonicalDeliveries([first, second]).length, 2);
  assert.equal(canonicalDeliveries([first, unknown]).length, 2);
  const historical = { ...first, id: "previous-app", runId: "previous-work" };
  assert.equal(canonicalDeliveries([historical, first, alias]).length, 2);
  assert.deepEqual(
    canonicalDeliveries([historical, first, alias]).map((value) => value.runId),
    ["previous-work", "delivery"],
  );
});

test("recovery labels distinguish actual verification failure from unavailable evidence and interrupted repair", () => {
  const failed = issue("export", {
    verification: {
      id: "check",
      findingId: "export",
      label: "导出",
      status: "failed",
      detail: "导出结果不完整。",
      evidence: [verifyEvidence()],
    },
  });
  const unavailable = issue("search", {
    verification: {
      id: "unknown",
      label: "搜索",
      status: "unavailable",
      detail: "连接中断，未取得结果。",
      evidence: [],
    },
  });
  const cases: Array<[Partial<ExperienceState>, string]> = [
    [{ status: "failed", phase: "discover" }, "重新体验"],
    [{ status: "failed", phase: "repair" }, "核对并继续"],
    [
      {
        status: "failed",
        phase: "verify",
        findings: [unavailable],
        selectedFindingIds: [unavailable.id],
      },
      "继续复验",
    ],
    [
      {
        status: "failed",
        phase: "verify",
        findings: [failed],
        selectedFindingIds: [],
        turnId: "verify-turn",
        checks: [failed.verification!],
      },
      "继续复验",
    ],
    [
      {
        status: "failed",
        phase: "verify",
        findings: [failed],
        selectedFindingIds: [failed.id],
        turnId: "verify-turn",
        checks: [failed.verification!],
      },
      "继续修复并复验",
    ],
    [{ status: "paused", phase: "repair" }, "继续"],
  ];
  for (const [changes, label] of cases) {
    const value = state(changes);
    assert.equal(experienceContinueLabel(value), label);
    assert.ok(renderView(binding(value)).includes(`<span>${label}</span>`));
  }
});

test("a new verification interruption cannot reuse the previous failed check, while its historical receipt remains readable", () => {
  const oldCheck = {
    id: "first-export-check",
    findingId: "export",
    label: "导出复验",
    status: "failed" as const,
    detail: "第一次导出仍不完整。",
    evidence: [verifyEvidence("verify-first")],
  };
  const found = issue("export", {
    title: "旧回合的导出失败",
    verification: oldCheck,
  });
  const current = state({
    status: "failed",
    phase: "verify",
    turnId: "verify-second",
    selectedFindingIds: ["export"],
    findings: [found],
    checks: [],
  });
  const staleChecks = { ...current, checks: [oldCheck] };
  for (const interrupted of [
    current,
    staleChecks,
    { ...staleChecks, turnId: null },
  ]) {
    assert.equal(experienceContinueLabel(interrupted), "继续复验");
    assert.deepEqual(experienceFailedFindings(interrupted), []);
    const html = renderView(binding(interrupted));
    assert.match(html, /<span>继续复验<\/span>/);
    assert.doesNotMatch(
      html,
      /<strong>旧回合的导出失败<\/strong>|继续修复并复验/,
    );
  }
  const currentCheck = {
    ...oldCheck,
    id: "second-export-check",
    evidence: [verifyEvidence("verify-second")],
  };
  const actualFailure = {
    ...current,
    checks: [currentCheck],
    findings: [{ ...found, verification: currentCheck }],
  };
  assert.equal(experienceContinueLabel(actualFailure), "继续修复并复验");
  assert.deepEqual(
    experienceFailedFindings(actualFailure).map((finding) => finding.id),
    ["export"],
  );
  const readOnlyInspection = {
    ...actualFailure,
    checks: [
      {
        ...currentCheck,
        evidence: [
          { ...verifyEvidence("verify-second"), kind: "inspection" as const },
        ],
      },
    ],
  };
  assert.equal(experienceContinueLabel(readOnlyInspection), "继续复验");
  assert.deepEqual(experienceFailedFindings(readOnlyInspection), []);
  const receipt: ExperienceCheckpoint = {
    id: "first-failure",
    phase: "verify",
    status: "failed",
    revision: 3,
    turnId: "verify-first",
    messageId: "first-failure-message",
    summary: "第一次复验未通过。",
    findings: [found],
    checks: [oldCheck],
    changes: [],
    at,
  };
  assert.deepEqual(
    experienceFailedFindings(receipt).map((finding) => finding.id),
    ["export"],
  );
  const historical = renderView({
    ...binding(current),
    current: false,
    state: receipt,
  });
  assert.match(historical, /<strong>旧回合的导出失败<\/strong>/);
  assert.doesNotMatch(historical, /继续修复并复验|type="checkbox"/);
});

test("a fresh discovery in the same run recommends only its actually observed finding IDs", () => {
  const value = {
    ...state({ findings: [issue("observed"), issue("older")] }),
    observedFindingIds: ["observed"],
  };
  assert.deepEqual(
    experienceRecommendedFindings(value, "experience").map(
      (finding) => finding.id,
    ),
    ["observed"],
  );
  assert.equal(
    experienceRecommendedFindings(
      { ...value, observedFindingIds: [] },
      "experience",
    ).length,
    0,
  );
  assert.equal(
    experienceRecommendedFindings(
      state({ findings: value.findings }),
      "experience",
    ).length,
    2,
  );
  assert.match(renderView(binding(value)), /处理所选 1 项并复验/);
});

test("different HTML entries share one lifecycle while preserving both open actions", () => {
  const artifacts = [
    artifact("app", "html-a", { previewService: server }),
    artifact("other", "html-b", { previewService: server }),
  ];
  const html = renderToStaticMarkup(
    createElement(ArtifactDelivery, {
      conversationId: "c",
      artifacts,
      changes: [],
      busy: false,
      readOnly: false,
      onOpen: async () => {},
      onServiceState: async () => {},
      onPreviewFile: () => {},
      onPreviewDiff: () => {},
    }),
  );
  // Even without conversation-level ownership, one delivery never repeats a lifecycle.
  assert.equal((html.match(/打开应用/g) ?? []).length, 2);
  assert.equal((html.match(/停止服务/g) ?? []).length, 1);
});

test("native selfme_present of the experience target leaves one application action and one re-experience entry in the combined reply", () => {
  const identity = "preview:file:///project/index.html";
  const nativeTarget = artifact("native-present", identity, {
    runId: "experience",
    title: "Field Notes",
    previewService: {
      ...server,
      runId: "experience",
      artifactId: "native-present",
    },
  });
  const sourceFile = artifact("source", identity, {
    runId: "experience",
    kind: "file",
    title: "index.html",
    path: "/project/index.html",
  });
  const documentation = artifact("notes", "", {
    runId: "experience",
    kind: "file",
    title: "Changes.md",
    path: "/project/Changes.md",
  });
  const fileChange = {
    ...message("observed", "repair-turn"),
    type: "fileChange",
    details: JSON.stringify({
      changes: [
        {
          path: "src/export.ts",
          kind: { type: "add" },
          diff: "export const fixed = true;\n",
        },
      ],
    }),
  };
  const value = binding(
    state({
      artifactIdentity: identity,
      phase: "verify",
      status: "completed",
      findings: [issue("search", { status: "resolved" })],
    }),
  );
  const renderCombined = (extra: DeliveryArtifact[] = []) =>
    renderToStaticMarkup(
      createElement(
        "div",
        null,
        createElement(ArtifactDelivery, {
          conversationId: "c",
          workId: "experience",
          artifacts: [nativeTarget, sourceFile, documentation, ...extra],
          changes: [fileChange],
          busy: false,
          readOnly: false,
          experienceTargetIdentity: identity,
          onExperience: async () => {},
          onOpen: async () => {},
          onServiceState: async () => {},
          onPreviewFile: () => {},
          onPreviewDiff: () => {},
        }),
        createElement(ExperienceView, {
          binding: value,
          busy: false,
          readOnly: false,
          running: false,
          onChoose: async () => {},
          onContinue: async () => {},
          onStop: async () => {},
          onSource: () => {},
          onOpen: async () => {},
          onExperience: async () => {},
        }),
      ),
    );
  const html = renderCombined();
  assert.equal((html.match(/体验并检查/g) ?? []).length, 1);
  assert.equal((html.match(/打开改进后应用/g) ?? []).length, 1);
  assert.doesNotMatch(html, /<span>打开应用<\/span>/);
  assert.equal((html.match(/停止服务/g) ?? []).length, 1);
  assert.match(html, /本轮变更 · 1 个文件|src/);
  assert.match(html, /<strong>index.html<\/strong>/);
  assert.match(html, /Changes.md/);
  const otherHtml = artifact(
    "settings-page",
    "preview:file:///project/settings.html",
    {
      runId: "experience",
      title: "Settings",
      path: "/project/settings.html",
      previewService: nativeTarget.previewService,
    },
  );
  const withOther = renderCombined([otherHtml]);
  assert.match(withOther, /<strong>Settings<\/strong>/);
  assert.equal((withOther.match(/<span>打开应用<\/span>/g) ?? []).length, 1);
  assert.equal((withOther.match(/体验并检查/g) ?? []).length, 2);
  assert.equal((withOther.match(/停止服务/g) ?? []).length, 1);
});

test("web target suppression uses normalized full URL identity without collapsing distinct query results or files", () => {
  const web = artifact("web", "", {
    kind: "web",
    path: null,
    url: "https://EXAMPLE.test:443/app?version=1#tab",
  });
  assert.equal(
    isExperienceTarget(web, "https://example.test/app?version=1"),
    true,
  );
  assert.equal(
    isExperienceTarget(web, "https://example.test/app?version=2"),
    false,
  );
  assert.equal(
    isExperienceTarget(web, "preview:file:///project/index.html"),
    false,
  );
  assert.equal(
    isExperienceTarget({ ...web, kind: "file", resourceKey: "same" }, "same"),
    false,
  );
});

test("a later uncompleted or partial work cannot steal a completed delivery's service controls", () => {
  const old = owner(state(), {
    id: "delivery",
    status: "completed",
    itemCount: 0,
  });
  const next = owner(state(), {
    id: "next",
    status: "running",
    createdAt: "2026-11-03T11:00:00.000Z",
    itemCount: 1,
  });
  const artifacts = [
    artifact("app", "html-a", { previewService: server }),
    artifact("next-app", "html-a", {
      runId: "next",
      previewService: { ...server, runId: "next", artifactId: "next-app" },
    }),
  ];
  assert.equal(
    deliveryServiceOwners([old, next], artifacts, []).get(server.id),
    "delivery/app",
  );
  assert.equal(
    deliveryServiceOwners(
      [old, { ...next, status: "completed" }],
      artifacts,
      [],
    ).get(server.id),
    "delivery/app",
  );
  const final = { ...message("done", "turn"), runId: "next" };
  assert.equal(
    deliveryServiceOwners([old, { ...next, status: "completed" }], artifacts, [
      final,
    ]).get(server.id),
    "next/next-app",
  );
});

test("matching CLI prose suppresses only the repeated experience summary", () => {
  const summary = "已经复现搜索问题。\n需要确认后再修改。";
  assert.equal(
    experienceSummary(summary, " 已经复现搜索问题。 需要确认后再修改。 "),
    "",
  );
  assert.equal(experienceSummary(summary, "正在运行测试。"), summary);
});

test("review actions translate the supplied preview label, including a stopped service", () => {
  const current = binding(state({ status: "completed", phase: "verify" }));
  const { service: preferences } = createAppPreferencesClient(
    async () => {
      throw Error("no IPC during render");
    },
    {
      revision: 0,
      language: "en",
      locale: "en",
      keepDisplayAwake: false,
      continueTasksWhenLocked: true,
      completionSound: true,
    },
  );
  for (const [serviceState, label] of [
    ["stopped", "Start and open"],
    ["running", "Open improved app"],
  ] as const) {
    const target = artifact("app", "html-a", {
      previewService: { ...server, state: serviceState },
    });
    const html = renderToStaticMarkup(
      createElement(LanguageProvider, {
        client: { preferences } as DesktopAPI,
        children: createElement(ExperienceView, {
          binding: current,
          busy: false,
          readOnly: false,
          running: false,
          openLabel: experiencePreviewAction(target, current, false).label,
          onOpen: async () => {},
          onChoose: async () => {},
          onContinue: async () => {},
          onStop: async () => {},
          onSource: () => {},
        }),
      }),
    );
    assert.ok(html.includes(label), label);
  }
});

test("historical, archived and old-scope previews cannot implicitly restart a stopped or unknown server", () => {
  const target = artifact("app", "html-a", {
    previewService: { ...server, state: "stopped" },
  });
  const current = binding(state({ status: "completed", phase: "verify" }));
  assert.equal(
    experiencePreviewAction(target, current, false).label,
    "启动并打开",
  );
  assert.equal(experiencePreviewAction(target, current, false).disabled, false);
  assert.equal(experiencePreviewAction(target, current, true).disabled, true);
  assert.equal(
    experiencePreviewAction(target, { ...current, current: false }, false)
      .disabled,
    true,
  );
  assert.equal(
    experiencePreviewAction(
      { ...target, previewService: undefined },
      current,
      true,
    ).disabled,
    true,
  );
  const running = { ...target, previewService: server };
  assert.equal(experiencePreviewAction(running, current, true).disabled, false);
  assert.equal(
    experiencePreviewAction(running, { ...current, current: false }, false)
      .label,
    "查看当前应用",
  );
  const remote = {
    ...target,
    kind: "web" as const,
    path: null,
    url: "https://example.test",
    previewService: undefined,
  };
  assert.equal(experiencePreviewAction(remote, current, true).disabled, false);
});

test("completed service handoff suppresses only its duplicate activity controls, not the original execution record", () => {
  const activity: WorkItem = {
    ...message("serve", "turn"),
    type: "commandExecution",
    command: "npm run dev",
    details: JSON.stringify({
      service: {
        id: "native-service",
        state: "running",
        url: "http://127.0.0.1:3000",
        owner: "CLI",
      },
    }),
  };
  const render = (servicesByItem?: Record<string, (typeof server)[]>) =>
    renderToStaticMarkup(
      createElement(ConversationActivity, {
        conversationId: "c",
        groupId: "g",
        items: [activity],
        status: "completed",
        servicesByItem,
      }),
    );
  assert.match(render(), /服务详情/);
  const handedOff = render({ "experience/serve": [] });
  assert.doesNotMatch(handedOff, /服务详情/);
  assert.match(handedOff, /npm run dev/);
});
